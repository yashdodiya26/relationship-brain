// External AI classification is intentionally disabled.
// Keep the existing interface so ingestion can continue without an AI provider.
async function classifyMessage(_rawText) {
    return {
        intent: 'other',
        task_type: null,
        meeting_datetime: null,
        summary: 'AI classification disabled',
        classification_status: 'disabled'
    };
}

module.exports = { classifyMessage };
