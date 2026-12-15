import { createHash } from "node:crypto";

const MEDIA_REQUEST_ID_PATTERN = /^[-A-Za-z0-9_.:]{8,160}$/;

export function normalizeMediaRequestId(value) {
  const requestId = String(value || "").trim();
  if (!MEDIA_REQUEST_ID_PATTERN.test(requestId)) {
    throw new TypeError("Media request id must be 8-160 safe characters");
  }
  return requestId;
}

export function buildMediaRequestFingerprint({
  kind,
  model,
  prompt,
  size,
  reference = null,
  seconds = null,
  mode = null,
} = {}) {
  const canonical = JSON.stringify({
    kind: String(kind || ""),
    model: String(model || ""),
    prompt: String(prompt || ""),
    size: String(size || ""),
    reference: reference == null ? null : String(reference),
    seconds: seconds == null ? null : String(seconds),
    mode: mode == null ? null : String(mode),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function findMediaRequest(tasks, {
  userId,
  kind,
  clientRequestId,
  requestFingerprint,
} = {}) {
  const task = (Array.isArray(tasks) ? tasks : []).find((item) => (
    String(item?.userId || "") === String(userId || "")
    && String(item?.kind || "") === String(kind || "")
    && String(item?.clientRequestId || "") === String(clientRequestId || "")
  )) || null;
  return {
    task,
    conflict: Boolean(task && String(task.requestFingerprint || "") !== String(requestFingerprint || "")),
  };
}

export function tryClaimMediaTask(activeTasks, taskId) {
  if (!(activeTasks instanceof Set)) {
    throw new TypeError("activeTasks must be a Set");
  }
  const normalizedTaskId = String(taskId || "");
  if (!normalizedTaskId || activeTasks.has(normalizedTaskId)) return false;
  activeTasks.add(normalizedTaskId);
  return true;
}

export function releaseMediaTask(activeTasks, taskId) {
  if (activeTasks instanceof Set) {
    activeTasks.delete(String(taskId || ""));
  }
}
