import { Router } from 'express';
import { AiController } from './ai.controller';
import { authMiddleware } from '@/middlewares/auth.middleware';

const router = Router();
const controller = new AiController();

router.use(authMiddleware);

router.post('/chat', controller.chat);
router.post('/chat/stream', controller.chatStream);
router.get('/usage', controller.getUsage);
router.get('/history', controller.getHistory);
router.delete('/history', controller.clearHistory);
router.post('/tts', controller.synthesizeSpeech);

export const AiRoute = router;
