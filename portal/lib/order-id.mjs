import { randomInt } from "node:crypto";

const TIMESTAMP_DIGITS = 13;
const SEQUENCE_DIGITS = 3;
const SEQUENCE_LIMIT = 10 ** SEQUENCE_DIGITS;
const MAX_TIMESTAMP = (10 ** TIMESTAMP_DIGITS) - 1;

function numericTimestamp(value) {
  const timestamp = Math.trunc(Number(value));
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > MAX_TIMESTAMP) {
    throw new RangeError("order timestamp must be a non-negative 13-digit integer");
  }
  return timestamp;
}

function numericSeed(value) {
  const seed = Math.trunc(Number(value));
  if (!Number.isSafeInteger(seed)) return 0;
  return ((seed % SEQUENCE_LIMIT) + SEQUENCE_LIMIT) % SEQUENCE_LIMIT;
}

export function createNumericOrderIdGenerator({
  now = Date.now,
  nextSeed = () => randomInt(0, SEQUENCE_LIMIT),
} = {}) {
  let logicalTimestamp = null;
  let sequence = 0;

  return function createNumericOrderId() {
    const timestamp = numericTimestamp(now());
    if (logicalTimestamp === null || timestamp > logicalTimestamp) {
      logicalTimestamp = timestamp;
      sequence = numericSeed(nextSeed());
    } else {
      sequence += 1;
      if (sequence >= SEQUENCE_LIMIT) {
        logicalTimestamp += 1;
        sequence = 0;
      }
    }
    return `${String(logicalTimestamp).padStart(TIMESTAMP_DIGITS, "0")}${String(sequence).padStart(SEQUENCE_DIGITS, "0")}`;
  };
}

export const createNumericOrderId = createNumericOrderIdGenerator();
