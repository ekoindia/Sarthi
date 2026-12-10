import { useCallback, useRef, useState } from "react";
import { getJob, submitAgentFeedback } from "../api";
import { ApiError, Job, SubmitFeedbackInput, SubmitFeedbackResult } from "../types";

export type FeedbackSubmitPhase = "idle" | "submitting" | "regenerating" | "done" | "error";

export interface UseSubmitFeedbackState {
  phase: FeedbackSubmitPhase;
  error: string | null;
  result: SubmitFeedbackResult | null;
  submit: (input: SubmitFeedbackInput) => Promise<SubmitFeedbackResult | null>;
  reset: () => void;
}

const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 60_000;

/**
 * Submits an AgentFeedback directive (functional-spec §6.3) and — for broad-scope
 * directives (micro_entrepreneur/segment/global) — polls the returned regeneration
 * job to completion (api-contract §8, §0.8), so the caller can show a settled outcome
 * rather than leaving "queued" on screen forever.
 */
export function useSubmitFeedback(): UseSubmitFeedbackState {
  const [phase, setPhase] = useState<FeedbackSubmitPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SubmitFeedbackResult | null>(null);
  const cancelledRef = useRef(false);

  const submit = useCallback(async (input: SubmitFeedbackInput) => {
    cancelledRef.current = false;
    setPhase("submitting");
    setError(null);
    setResult(null);
    try {
      const res = await submitAgentFeedback(input);
      setResult(res);

      if (res.kind === "sync") {
        setPhase("done");
        return res;
      }

      setPhase("regenerating");
      const started = Date.now();
      let job: Job = {
        id: res.job.id,
        type: "agent_feedback_regeneration",
        status: res.job.status,
        created_at: new Date().toISOString(),
      };
      while (
        !cancelledRef.current &&
        (job.status === "queued" || job.status === "running") &&
        Date.now() - started < POLL_TIMEOUT_MS
      ) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        if (cancelledRef.current) break;
        job = await getJob(res.job.id);
      }
      if (cancelledRef.current) return res;
      setPhase(job.status === "failed" ? "error" : "done");
      if (job.status === "failed") {
        setError(job.error?.message ?? "The agent could not finish re-planning.");
      }
      return res;
    } catch (e) {
      if (cancelledRef.current) return null;
      setPhase("error");
      setError(e instanceof ApiError ? e.message : "Could not submit feedback to the agent.");
      return null;
    }
  }, []);

  const reset = useCallback(() => {
    cancelledRef.current = true;
    setPhase("idle");
    setError(null);
    setResult(null);
  }, []);

  return { phase, error, result, submit, reset };
}
