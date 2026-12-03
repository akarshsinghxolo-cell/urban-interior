// Old cached clients must never fall back to a billable speech provider.
export async function POST() {
  return Response.json({
    error: 'Voice typing is now free and runs on your device. Refresh Urban Castle to use it.',
    code: 'local_dictation_required',
    retryable: false,
  }, {status: 410});
}
