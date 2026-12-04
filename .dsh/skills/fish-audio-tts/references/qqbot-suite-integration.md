# QQ Bot Suite Fish Audio integration

This reference describes the current plugin implementation so advice stays within the tool's actual capabilities.

## Fields currently used

When Fish Audio is selected in QQ Bot Suite settings, `qq_voice_say` sends a request to the configured Fish Audio TTS endpoint:

| Tool or config value | Fish Audio request |
| --- | --- |
| `text` | Request `text`, including any tags the model intentionally wrote. |
| `voice` or configured TTS voice | `reference_id` when non-empty. |
| Configured TTS model | `model` request header. |
| `speed` | `prosody.speed` when supplied. |
| Configured format | `format` (`wav`, `mp3`, or `opus`). |
| Configured API key | Bearer authorization header. |

The plugin does not silently add tags. The model chooses whether to write them, guided by the tool description and this Skill.

## Synchronous and background behavior

- `background=true` submits synthesis and file delivery to the background task queue and immediately returns a task id.
- Omitted `background` or `background=false` waits for synthesis and returns the generated result in the current tool call.
- `reply=true` identifies a voice clip as the direct answer. In synchronous mode, duplicate text is suppressed only when the audio was successfully sent.
- ASR remains synchronous. This Skill only guides TTS text.

## Fish options not exposed by this tool

The supplied Fish Audio Skill describes additional request settings and scripts. The current `qq_voice_say` tool does not expose these options:

- `volume`, `temperature`, `latency`, `chunk_length`, `sample_rate`, and `mp3_bitrate`.
- Multiple `reference_ids` and multi-speaker request bodies.
- Repeated takes, best-of-N selection, target metric selection, audio metric analysis, silence removal, segment loudness normalization, and concatenation.
- Fish API model/voice discovery and validation.

Do not claim these are applied. The provider may accept options at the API level, but the plugin does not currently send them. The existing `speed` argument is the only per-call synthesis control beyond text and voice.

## Applying this Skill

The Skill's role is to help the model form appropriate `text` and choose the existing tool modes. It does not run separate scripts or create an untracked local proxy. Use the configured plugin endpoint and credentials.
