import type { Prediction as ReplicatePrediction } from 'replicate';

// The fields we read from a prediction, whether it came from a webhook or from GET /predictions/{id}
export type Prediction = Pick<ReplicatePrediction, 'id' | 'status' | 'output' | 'error'>;

// Once a job is here it never moves again, whatever arrives later
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
export const FINAL: readonly JobStatus[] = ['succeeded', 'failed', 'canceled'];
export const isFinal = (status: string) => (FINAL as readonly string[]).includes(status);

// Replicate's terminal statuses; "aborted" (stopped before it started, e.g. a deadline) counts as failed for us
export const isTerminal = (status: Prediction['status']) => ['succeeded', 'failed', 'canceled', 'aborted'].includes(status);
export const jobStatusOf = (status: Prediction['status']): JobStatus =>
  status === 'succeeded' ? 'succeeded' : status === 'canceled' ? 'canceled' : 'failed';

// Just enough of a database for this folder: pg in production, an in-memory fake in the tests
export type Query = <R = any>(sql: string, params?: unknown[]) => Promise<{ rows: R[]; rowCount: number | null }>;
export type Db = {
  query: Query;
  // Runs fn in one transaction: COMMIT if it resolves, ROLLBACK if it throws
  tx: <T>(fn: (query: Query) => Promise<T>) => Promise<T>;
};
