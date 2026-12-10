import { useCallback, useRef, useState } from 'react';
import { commitImportBatch, getImportBatch, getImportRows, getJob, uploadFile } from '../api/imports';
import { ApiRequestError } from '../api/http';
import type { ImportBatch, ImportCommitResult, ImportRow } from '../types';

export type ImportFlowStage = 'idle' | 'uploading' | 'validating' | 'review' | 'committing' | 'done' | 'error';

export interface ImportFlowState {
  stage: ImportFlowStage;
  batch: ImportBatch | null;
  rows: ImportRow[];
  error: string | null;
  result: ImportCommitResult | null;
}

const POLL_MS = 900;

/**
 * Drives the shared bulk-upload mechanics (docs/specs/api-contract.md §6) for any
 * of the five importable entities: upload -> poll validation -> per-row
 * review (with diff preview / per-row errors) -> partial-by-row commit.
 */
export function useImportFlow(collectionPath: string) {
  const [state, setState] = useState<ImportFlowState>({
    stage: 'idle',
    batch: null,
    rows: [],
    error: null,
    result: null,
  });
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const loadRows = useCallback(async (batchId: string) => {
    const res = await getImportRows(batchId);
    setState((prev) => ({ ...prev, rows: res.data }));
  }, []);

  const pollBatch = useCallback(
    (batchId: string) => {
      const tick = async () => {
        try {
          const batch = await getImportBatch(batchId);
          setState((prev) => ({ ...prev, batch }));
          if (batch.status === 'validating') {
            pollTimer.current = setTimeout(tick, POLL_MS);
          } else if (batch.status === 'ready_to_commit') {
            await loadRows(batchId);
            setState((prev) => ({ ...prev, stage: 'review' }));
          } else {
            setState((prev) => ({ ...prev, stage: 'done' }));
          }
        } catch (err) {
          setState((prev) => ({
            ...prev,
            stage: 'error',
            error: err instanceof ApiRequestError ? err.message : 'Failed to check import status',
          }));
        }
      };
      tick();
    },
    [loadRows],
  );

  const upload = useCallback(
    async (file: File, businessId: string | undefined) => {
      stopPolling();
      setState({ stage: 'uploading', batch: null, rows: [], error: null, result: null });
      try {
        const { import_batch } = await uploadFile(collectionPath, file, businessId);
        setState((prev) => ({ ...prev, stage: 'validating', batch: import_batch }));
        pollBatch(import_batch.id);
      } catch (err) {
        setState((prev) => ({
          ...prev,
          stage: 'error',
          error: err instanceof ApiRequestError ? err.message : 'Upload failed',
        }));
      }
    },
    [collectionPath, pollBatch, stopPolling],
  );

  const commit = useCallback(
    async (rowNumbers?: number[]) => {
      if (!state.batch) return;
      setState((prev) => ({ ...prev, stage: 'committing' }));
      try {
        const { job } = await commitImportBatch(state.batch.id, rowNumbers);
        const pollJob = async (): Promise<void> => {
          const j = await getJob(job.id);
          if (j.status === 'succeeded' || j.status === 'partially_succeeded') {
            setState((prev) => ({
              ...prev,
              stage: 'done',
              result: (j.result as ImportCommitResult) ?? null,
            }));
          } else if (j.status === 'failed') {
            setState((prev) => ({ ...prev, stage: 'error', error: j.error ?? 'Commit failed' }));
          } else {
            setTimeout(pollJob, POLL_MS);
          }
        };
        await pollJob();
      } catch (err) {
        setState((prev) => ({
          ...prev,
          stage: 'error',
          error: err instanceof ApiRequestError ? err.message : 'Commit failed',
        }));
      }
    },
    [state.batch],
  );

  const reset = useCallback(() => {
    stopPolling();
    setState({ stage: 'idle', batch: null, rows: [], error: null, result: null });
  }, [stopPolling]);

  return { state, upload, commit, reset };
}
