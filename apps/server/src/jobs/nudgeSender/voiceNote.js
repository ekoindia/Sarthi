'use strict';

// Builds the spoken-Hindi SCRIPT for a WhatsApp voice-note version of a
// Nudge, per explicit user request 2026-09-11: "the same message which we
// are sending... can we send the same in voice note on whatsapp" — same
// real Goal/CSP data, same natural sentence composeCopy() already writes
// for the email body's `lead` line (the desi, spoken register — this is
// literally the same wording already approved as the monthly_progress
// WhatsApp template's message text). No new copy to invent: pickShape()
// picks the same one of 5 shapes every other channel picks from this
// Nudge's real Goal/focus-plan state, so the voice note always says the
// same thing the WhatsApp text/email versions of this Nudge say.
//
// This is ONLY the script-generation half of "voice note" — turning
// `script` into an actual audio file (TTS) and delivering it as a real
// WhatsApp voice note both need a confirmed provider first: goinfinito's
// CERF API has unused media fields (mediadata/b_urlinfo/contenttype in
// channelSettings/goinfinito.js) but no documented value for what an audio
// send actually needs — that's a pending question out to goinfinito
// support. Once that comes back, an audio sender module wires in here,
// consuming `script` as its TTS input; nothing here should be duplicated
// when that lands.

const { pickShape, composeCopy } = require('./emailTemplate');

// buildVoiceNoteScript({ me, goal, product, nudge, focusPlan }) ->
//   { shape, script }
// `script` is ready to hand straight to a Hindi TTS engine — no further
// formatting needed (it's already a complete, natural spoken sentence, not
// template-variable fragments like the WhatsApp text version uses).
function buildVoiceNoteScript(input) {
  const shape = pickShape(input);
  const { lead } = composeCopy(shape, input);
  return { shape, script: lead };
}

module.exports = { buildVoiceNoteScript };
