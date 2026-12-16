// How long a wire recording survives the automatic cleanup: a recording that
// started more than this long ago is deleted by pruneRecordings
// (backend/platform/wireRecording.ts), unless it is marked keep. The cleanup
// and the viewer (which shows when an unkept recording will be removed) read
// this one number, so the page never guesses the rule.
export const WIRE_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;