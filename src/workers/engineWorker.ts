import { computeEngineBestMove } from '../shared/engine.ts';
import type { DifficultyLevel, EngineMoveSuggestion } from '../shared/types.ts';

interface EngineWorkerRequest {
  requestId: number;
  fen: string;
  difficulty: DifficultyLevel;
  timeBudgetMs?: number;
}

interface EngineWorkerResponse {
  requestId: number;
  result: EngineMoveSuggestion | null;
}

self.onmessage = (event: MessageEvent<EngineWorkerRequest>) => {
  const { requestId, fen, difficulty, timeBudgetMs } = event.data;
  try {
    const result = computeEngineBestMove(fen, difficulty, timeBudgetMs);
    const response: EngineWorkerResponse = { requestId, result };
    self.postMessage(response);
  } catch {
    const response: EngineWorkerResponse = { requestId, result: null };
    self.postMessage(response);
  }
};
