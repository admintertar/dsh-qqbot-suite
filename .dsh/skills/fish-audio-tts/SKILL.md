---
name: fish-audio-tts
description: Fish Audio TTS for natural QQ voice replies and local speech synthesis with the QQ Bot Suite profile's saved API key. Use when qq_voice_say is configured for Fish Audio, when the user asks for expressive or pronunciation-sensitive speech, or when the user explicitly requests a local Fish Audio audio file.
---

# Fish Audio TTS

Use the configured Fish Audio provider and voice from the QQ Bot Suite settings. The `qq_voice_say` tool sends `text` as Fish Audio's `text` field, maps `voice` to `reference_id`, maps `speed` to `prosody.speed`, and sends the configured model in the request header. Keep the requested words and meaning intact.

For the full tag vocabulary, measured interactions, and scenario examples, see [tag reference](references/tags.md) and [scenario recipes](references/recipes.md). For the current tool's supported request fields and unavailable Fish controls, see [QQ Bot Suite integration](references/qqbot-suite-integration.md).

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

## Generate one local audio file

When the user explicitly asks for a standalone audio file on this machine, use the bundled script. It reads the Fish Audio provider, saved API key, endpoint, model, voice ID, and format from the selected DSH profile. Do not print or copy the API key.

```powershell
node .dsh/skills/fish-audio-tts/scripts/fish_tts.mjs --text "要念的文本" --out .\speech.mp3
```

The default profile is `desktop`. Select another profile with `--profile web`, or set `DSH_PROFILE`. Set a custom DSH home with `DSH_HOME` when needed. An optional `--speed 0.95` overrides the configured default for this one request. Tags in `--text` are passed to Fish Audio unchanged.

The script calls the same proxy-aware network utility bundled with QQ Bot Suite and uses the endpoint saved in the profile. It writes the returned audio to the requested path and refuses to overwrite an existing file.
