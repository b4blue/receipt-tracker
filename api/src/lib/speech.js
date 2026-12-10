'use strict';

// Azure AI Speech over REST: short-audio speech to text and neural text to speech.
// English and Serbian. The browser records and sends 16 kHz mono WAV; the key stays here.

const { env, ServiceError, fetchWithRetry } = require('./config');
const { toLatin, toCyrillic } = require('./serbian');
const { traced } = require('./telemetry');

const VOICES = { 'en-US': 'en-US-AvaNeural', 'sr-RS': 'sr-RS-SophieNeural' };
const LOCALES = Object.keys(VOICES);

/** Speech to text for up to 60 s of audio. Serbian comes back in Latin script. */
async function transcribe(wav, locale) {
  const res = await fetchWithRetry(
    `https://${env('SPEECH_REGION')}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${locale}&format=detailed`,
    {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': env('SPEECH_KEY'), 'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000' },
      body: wav,
    },
    2,
  );
  if (!res.ok) throw new ServiceError('Speech', res.status, await res.text());
  const body = await res.json();
  if (body.RecognitionStatus !== 'Success' || !body.DisplayText) return { text: '', status: body.RecognitionStatus };
  const text = locale === 'sr-RS' ? toLatin(body.DisplayText) : body.DisplayText;
  return { text, confidence: body.NBest?.[0]?.Confidence ?? null, status: 'Success' };
}

/** What a voice should say: no markdown, no citation markers, currencies as words. */
function spokenText(text, locale) {
  let out = String(text)
    .replace(/\[receipt:[^\]]*\]/g, '')
    .replace(/\*\*/g, '')
    .replace(/^\s*[-•*]\s+/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\b(RSD|EUR)\s+(\d[\d.,]*\d|\d)/g, '$2 $1') // "RSD 969.58" is said "969.58 dinars"
    .trim();
  if (locale === 'sr-RS') out = toCyrillic(out.replace(/\bRSD\b/g, 'dinara').replace(/\bEUR\b/g, 'evra'));
  else out = out.replace(/\bRSD\b/g, 'dinars').replace(/\bEUR\b/g, 'euros');
  return out;
}

const escapeXml = (s) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

/** Text to speech: returns MP3 bytes. */
async function synthesize(text, locale) {
  const ssml = `<speak version="1.0" xml:lang="${locale}"><voice name="${VOICES[locale]}">${escapeXml(spokenText(text, locale))}</voice></speak>`;
  const res = await fetchWithRetry(`https://${env('SPEECH_REGION')}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': env('SPEECH_KEY'),
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'receipt-tracker',
    },
    body: ssml,
  }, 2);
  if (!res.ok) throw new ServiceError('Speech', res.status, await res.text());
  return Buffer.from(await res.arrayBuffer());
}

module.exports = {
  transcribe: traced('Speech', 'speech to text', transcribe, {
    unitsOf: (_result, wav) => ({ audioSeconds: Math.round(((wav.length - 44) / 32000) * 10) / 10 }), // 16 kHz 16-bit mono
  }),
  synthesize: traced('Speech', 'text to speech', synthesize, { unitsOf: (_result, text) => ({ characters: text.length }) }),
  spokenText,
  VOICES,
  LOCALES,
};
