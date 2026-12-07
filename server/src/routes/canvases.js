import express from 'express';
import { prisma } from '../lib/prisma.js';
import { z } from 'zod';
import crypto from 'crypto';
import { requireAuth, optionalAuth } from '../middleware/requireAuth.js';
import { resolveAccess } from '../utils/resolveAccess.js';
import rateLimit from 'express-rate-limit';
import { sendMail } from '../lib/mailer.js';
import { collaboratorInviteEmail } from '../emails/collaboratorInvite.js';

const router = express.Router();

const createCanvasSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  elements: z.array(z.unknown()).optional(),
  appState: z.record(z.unknown()).optional(),
});

const updateCanvasSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  elements: z.array(z.unknown()).optional(),
  appState: z.record(z.unknown()).optional(),
}).refine((data) => Object.keys(data).length > 0, {
  message: 'At least one field is required',
});

const shareCanvasSchema = z.object({
  isPublic: z.boolean(),
  publicRole: z.enum(['viewer', 'editor']).nullable(),
});

const collaboratorSchema = z.object({
  email: z.string().email(),
  role: z.enum(['viewer', 'editor']),
});

const validateBody = (schema) => (req, res, next) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: 'Invalid request', issues: parsed.error.flatten().fieldErrors });
    return;
  }
  req.body = parsed.data;
  next();
};

const inviteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many invites sent. Please try again later.' },
  keyGenerator: (req) => req.user?.userId || req.ip,
});

const validateCanvasId = (req, res, next) => {
  const { id } = req.params;
  const isValidObjectId = /^[a-f0-9]{24}$/.test(id);

  if (!isValidObjectId) {
    res.status(400).json({ message: 'Invalid canvas id' });
    return;
  }
  next();
};

const serializeCanvas = (canvas, role = 'owner') => ({
  id: canvas.id.toString(),
  title: canvas.title,
  elements: canvas.elements || [],
  appState: canvas.appState || {},
  isPublic: canvas.isPublic,
  publicRole: canvas.publicRole,
  shareToken: canvas.shareToken ?? undefined,
  createdAt: canvas.createdAt,
  updatedAt: canvas.updatedAt,
  role, // include the role in the response
});

const serializeCanvasSummary = (canvas) => ({
  id: canvas.id.toString(),
  title: canvas.title,
  updatedAt: canvas.updatedAt,
  createdAt: canvas.createdAt,
});

const findCanvasForAccess = async (req, res) => {
  const canvas = await prisma.canvas.findUnique({ where: { id: req.params.id } });
  if (!canvas) {
    res.status(404).json({ message: 'Canvas not found' });
    return null;
  }
  return canvas;
};

// --- NON-AUTH ROUTES ---

router.get('/shared/:shareToken', optionalAuth, async (req, res, next) => {
  try {
    const { shareToken } = req.params;
    const canvas = await prisma.canvas.findUnique({ where: { shareToken } });
    
    if (!canvas || !canvas.isPublic) {
      return res.status(404).json({ message: 'Canvas not found or is no longer shared' });
    }

    const role = await resolveAccess({ canvas, userId: req.user?.userId });
    if (role === 'none') {
      return res.status(403).json({ message: 'You do not have access to this canvas' });
    }

    res.json({ canvas: serializeCanvas(canvas, role) });
  } catch (error) {
    next(error);
  }
});

// --- AUTH ROUTES ---

router.use(requireAuth);

router.post('/', validateBody(createCanvasSchema), async (req, res, next) => {
  try {
    const canvas = await prisma.canvas.create({ data: {
      userId: req.user.userId,
      title: req.body.title || 'Untitled',
      elements: req.body.elements || [],
      appState: req.body.appState || {},
    } });
    res.status(201).json({ canvas: serializeCanvas(canvas, 'owner') });
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req, res, next) => {
  try {
    // Only show canvases where the user is the owner (can be expanded to show collaborated later)
    const canvases = await prisma.canvas.findMany({
      where: { userId: req.user.userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    res.json({ canvases: canvases.map(serializeCanvasSummary) });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', validateCanvasId, async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const role = await resolveAccess({ canvas, userId: req.user.userId });
    if (role === 'none') {
      return res.status(403).json({ message: 'You do not have access to this canvas' });
    }

    res.json({ canvas: serializeCanvas(canvas, role) });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', validateCanvasId, validateBody(updateCanvasSchema), async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const role = await resolveAccess({ canvas, userId: req.user.userId });
    if (!['owner', 'editor'].includes(role)) {
      return res.status(403).json({ message: 'You do not have permission to edit this canvas' });
    }

    const data = {};
    if (req.body.title !== undefined) data.title = req.body.title;
    if (req.body.elements !== undefined) data.elements = req.body.elements;
    if (req.body.appState !== undefined) data.appState = { ...canvas.appState, ...req.body.appState };
    const updated = await prisma.canvas.update({ where: { id: canvas.id }, data });
    res.json({ canvas: serializeCanvas(updated, role) });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', validateCanvasId, async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const role = await resolveAccess({ canvas, userId: req.user.userId });
    if (role !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can delete this canvas' });
    }

    await prisma.canvas.delete({ where: { id: canvas.id } });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// --- SHARING ROUTES ---

router.post('/:id/share', validateCanvasId, validateBody(shareCanvasSchema), async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const role = await resolveAccess({ canvas, userId: req.user.userId });
    if (role !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can modify sharing settings' });
    }

    const updated = await prisma.canvas.update({
      where: { id: canvas.id },
      data: {
        isPublic: req.body.isPublic,
        publicRole: req.body.publicRole,
        shareToken: req.body.isPublic && !canvas.shareToken ? crypto.randomUUID() : canvas.shareToken,
      },
    });
    res.json({ canvas: serializeCanvas(updated, 'owner') });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/revoke', validateCanvasId, async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const role = await resolveAccess({ canvas, userId: req.user.userId });
    if (role !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can revoke sharing' });
    }

    const [updated] = await prisma.$transaction([
      prisma.canvas.update({ where: { id: canvas.id }, data: { isPublic: false, publicRole: null, shareToken: null } }),
      prisma.canvasCollaborator.deleteMany({ where: { canvasId: canvas.id } }),
    ]);
    res.json({ canvas: serializeCanvas(updated, 'owner') });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/collaborators', validateCanvasId, inviteLimiter, validateBody(collaboratorSchema), async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const accessRole = await resolveAccess({ canvas, userId: req.user.userId });
    if (accessRole !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can invite collaborators' });
    }

    const invitedUser = await prisma.user.findUnique({ where: { email: req.body.email.toLowerCase() } });
    if (!invitedUser) {
      return res.status(404).json({ message: 'This user needs to sign up first' });
    }

    if (invitedUser.id.toString() === req.user.userId) {
      return res.status(400).json({ message: 'You cannot invite yourself' });
    }

    const collabo = await prisma.canvasCollaborator.upsert({
      where: { canvasId_userId: { canvasId: canvas.id, userId: invitedUser.id } },
      create: { canvasId: canvas.id, userId: invitedUser.id, role: req.body.role },
      update: { role: req.body.role },
      include: { member: { select: { id: true, email: true, name: true, avatarUrl: true } } },
    });

    let emailSent = false;
    try {
      const owner = await prisma.user.findUnique({ where: { id: req.user.userId }, select: { name: true, email: true } });
      const ownerName = owner?.name || owner?.email || 'Someone';
      const canvasLink = `${process.env.CLIENT_URL}/canvas/${canvas.id}`;

      const mailResult = await sendMail({
        to: invitedUser.email,
        subject: 'You have been invited to a canvas on Xcalidraw',
        html: collaboratorInviteEmail({
          ownerName,
          canvasTitle: canvas.title || 'Untitled',
          role: req.body.role,
          canvasLink
        }),
        text: `${ownerName} gave you ${req.body.role} access to '${canvas.title || 'Untitled'}'. Open it here: ${canvasLink}`
      });
      emailSent = mailResult.success;
    } catch (emailError) {
      console.error('Failed to dispatch collaborator invite email:', emailError);
    }

    res.json({
      collaborator: {
        id: collabo.member.id.toString(),
        email: collabo.member.email,
        name: collabo.member.name ?? undefined,
        avatarUrl: collabo.member.avatarUrl ?? undefined,
        role: collabo.role
      },
      emailSent
    });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/collaborators', validateCanvasId, async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const accessRole = await resolveAccess({ canvas, userId: req.user.userId });
    if (accessRole !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can view collaborators' });
    }

    const collaborators = await prisma.canvasCollaborator.findMany({
      where: { canvasId: canvas.id },
      include: { member: { select: { id: true, email: true, name: true, avatarUrl: true } } },
    });

    res.json({
      collaborators: collaborators.map(c => ({
        id: c.member.id.toString(),
        email: c.member.email,
        name: c.member.name ?? undefined,
        avatarUrl: c.member.avatarUrl ?? undefined,
        role: c.role
      }))
    });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id/collaborators/:userId', validateCanvasId, async (req, res, next) => {
  try {
    const canvas = await findCanvasForAccess(req, res);
    if (!canvas) return;

    const accessRole = await resolveAccess({ canvas, userId: req.user.userId });
    if (accessRole !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can remove collaborators' });
    }

    await prisma.canvasCollaborator.deleteMany({ where: { canvasId: canvas.id, userId: req.params.userId } });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
