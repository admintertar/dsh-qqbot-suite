---
name: fish-audio-tts
description: Fish Audio TTS writing guidance for natural QQ voice replies, including emotion tags, short-phrase pacing, pronunciation hints, and voice selection. Use when qq_voice_say is configured for Fish Audio and the user asks for expressive, emotional, narrated, or pronunciation-sensitive speech.
---

# Fish Audio TTS

Use the configured Fish Audio provider and voice from the QQ Bot Suite settings. The `qq_voice_say` tool sends `text` as Fish Audio's `text` field, maps `voice` to `reference_id`, maps `speed` to `prosody.speed`, and sends the configured model in the request header. Keep the requested words and meaning intact.

## Natural conversational speech

- For an ordinary reply, send plain text. Do not add acting tags by default.
- When the user asks for a particular emotion or delivery, add one short tag at the beginning of each matching phrase, such as `[happy]`, `[calm]`, `[empathetic]`, `[curious]`, `[sad]`, or `[confident]`.
- Keep tag scope short. Split long passages at natural sentence boundaries and repeat the appropriate tag at the start of a new phrase when needed.
- Use `[sighing]`, `[laughing]`, `[whispering]`, `[panting]`, or `[gasping]` only when the requested scene calls for that audible effect. Do not infer intimate, sexual, or breathy delivery from ordinary conversation.
- Avoid stacking conflicting tags. In particular, soft or whispering delivery can work against breathy delivery.
- Put spoken pauses in the text with punctuation. Use `(break)` sparingly when an audible pause is explicitly wanted.

## Pronunciation and names

- Preserve names, numbers, and wording unless the user requests normalization.
- If a short Chinese name or word is repeatedly mispronounced, use Fish Audio's phoneme form for just that word: `<|phoneme_start|>pin1<|phoneme_end|>`, with tone-number pinyin.
- Use speed only for a requested pacing change. Keep it in the supported range expected by Fish Audio, typically 0.5–2.0.

## Tool behavior

- `background=true` submits TTS to the plugin's background queue and returns immediately. Use it when the conversation should continue while audio is produced.
- Omit `background` or set it to `false` when the current turn needs to wait for the generated audio result.
- Set `reply=true` only when the generated audio itself is the direct answer. The tool handles avoiding a duplicate text reply when synchronous audio delivery succeeds.
- For a standalone voice clip, keep `reply` unset so the assistant can also give a short text response.

This Skill guides text supplied to the existing tool. It does not change provider settings, invent a voice ID, or run batch audio production.
