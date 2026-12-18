import { Response } from 'express';
import { exitWorkerProcess } from '../../shared/exit-worker-process.js';

export function flushResponseThen(
  res: Response,
  payload: unknown,
  action: () => void | Promise<void>
): void {
  res.on('finish', async () => {
    try {
      await action();
    } finally {
      exitWorkerProcess(0);
    }
  });
  res.json(payload);
}
