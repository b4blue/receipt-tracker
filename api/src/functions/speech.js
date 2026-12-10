'use strict';

// Voice for the assistant (Azure AI Speech, free tier):
//   POST /api/speech/transcribe?lang=en-US|sr-RS   body: 16 kHz mono WAV, up to 60 s -> { text }
//   POST /api/speech/speak   { text }   -> MP3. The language is detected with Translator, so a
//                                          Serbian answer gets the Serbian voice.
// Both count toward a per-user daily speech limit.

const { http } = require('../lib/telemetry');
const { requireUser } = require('../lib/auth');
const { optionalEnv, ServiceError } = require('../lib/config');
const { countUse } = require('../lib/usage');
const { todayIn } = require('../lib/assistant');
const { transcribe, synthesize, LOCALES } = require('../lib/speech');
const { detectLanguage } = require('../lib/translator');
const { SERBO_CROATIAN } = require('../lib/items');

const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // 60 s of 16 kHz 16-bit mono is 1.9 MB
const MAX_SPEAK_CHARS = 1500;

async function overLimit(userId) {
  const limit = Number(optionalEnv('SPEECH_DAILY_LIMIT', '100'));
  const used = await countUse(userId, todayIn(optionalEnv('TIME_ZONE', 'Europe/Belgrade')).today, 'speech');
  return used > limit ? { status: 429, jsonBody: { error: `That's today's limit of ${limit} voice requests.` } } : null;
}

function failure(context, err, message) {
  context.error(err);
  if (err instanceof ServiceError && (err.status === 403 || err.status === 429)) {
    return { status: 429, jsonBody: { error: 'Speech free-tier limit reached. Try again later.' } };
  }
  return { status: 502, jsonBody: { error: message } };
}

/** 'sr-RS' if the text is Serbian (or Bosnian/Croatian), otherwise 'en-US'. */
async function speechLocale(text, context) {
  if (/[Ѐ-ӿ]/.test(text) || /[čćđšž]/i.test(text)) return 'sr-RS';
  try {
    const { language } = await detectLanguage(text.slice(0, 500));
    return SERBO_CROATIAN.has(language) ? 'sr-RS' : 'en-US';
  } catch (err) {
    context.warn('Language detection failed, using English', err);
    return 'en-US';
  }
}

http('speechTranscribe', {
  route: 'speech/transcribe',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    const locale = request.query.get('lang') || 'en-US';
    if (!LOCALES.includes(locale)) return { status: 400, jsonBody: { error: `lang must be one of ${LOCALES.join(', ')}.` } };
    if (!(request.headers.get('content-type') || '').startsWith('audio/wav')) {
      return { status: 415, jsonBody: { error: 'Send 16 kHz mono WAV audio.' } };
    }
    const audio = Buffer.from(await request.arrayBuffer());
    if (audio.length < 1000) return { status: 400, jsonBody: { error: 'The recording is empty.' } };
    if (audio.length > MAX_AUDIO_BYTES) return { status: 413, jsonBody: { error: 'Recordings can be up to 60 seconds.' } };
    try {
      const limited = await overLimit(user.userId);
      if (limited) return limited;
      const result = await transcribe(audio, locale);
      if (!result.text) return { status: 422, jsonBody: { error: 'Sorry, I didn\'t catch that. Try again a bit closer to the microphone.' } };
      return { jsonBody: { text: result.text, confidence: result.confidence, locale } };
    } catch (err) {
      return failure(context, err, 'Speech recognition failed.');
    }
  },
});

http('speechSpeak', {
  route: 'speech/speak',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    let body;
    try {
      body = await request.json();
    } catch {
      return { status: 400, jsonBody: { error: 'Body must be JSON.' } };
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) return { status: 400, jsonBody: { error: 'text is required.' } };
    if (text.length > MAX_SPEAK_CHARS) return { status: 413, jsonBody: { error: `Text can be up to ${MAX_SPEAK_CHARS} characters.` } };
    try {
      const limited = await overLimit(user.userId);
      if (limited) return limited;
      const locale = await speechLocale(text, context);
      const audio = await synthesize(text, locale);
      return { body: audio, headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Speech-Locale': locale } };
    } catch (err) {
      return failure(context, err, 'Speech synthesis failed.');
    }
  },
});

module.exports = { speechLocale };
