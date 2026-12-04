# Fish Audio text tags

These tags are written directly in the `text` passed to Fish Audio. The vocabulary below is adapted from the supplied Fish Audio Skill and its reported local experiments. Provider behavior can vary by model and voice.

## Emotion anchors

Common emotion anchors include:

`[happy]` `[sad]` `[angry]` `[excited]` `[calm]` `[nervous]` `[confident]` `[surprised]` `[satisfied]` `[delighted]` `[scared]` `[worried]` `[upset]` `[frustrated]` `[depressed]` `[empathetic]` `[embarrassed]` `[disgusted]` `[moved]` `[proud]` `[relaxed]` `[grateful]` `[curious]` `[sarcastic]`

Additional anchors include:

`[disdainful]` `[unhappy]` `[anxious]` `[hysterical]` `[indifferent]` `[uncertain]` `[doubtful]` `[confused]` `[disappointed]` `[regretful]` `[guilty]` `[ashamed]` `[jealous]` `[envious]` `[hopeful]` `[optimistic]` `[pessimistic]` `[nostalgic]` `[lonely]` `[bored]` `[contemptuous]` `[sympathetic]` `[compassionate]` `[determined]` `[resigned]`

Intensity modifiers can be used where they make sense, for example `[slightly sad]` or `[very excited]`. Prefer known anchors over long invented descriptions.

## Tone, vocal effects, and cues

Tone and delivery anchors include `[in a hurry tone]`, `[shouting]`, `[screaming]`, `[whispering]`, `[soft tone]`, and `[emphasis]`.

Vocal effect anchors include `[laughing]`, `[chuckling]`, `[sobbing]`, `[crying loudly]`, `[sighing]`, `[groaning]`, `[breathy]`, `[moaning]`, `[panting]`, `[gasping]`, `[yawning]`, `[snoring]`, and `[clear throat]`.

Scene cues include `[audience laughing]`, `[background laughter]`, `[crowd laughing]`, `[break]`, and `[long-break]`. Use these only when appropriate to the requested content. For normal conversation, plain text remains the default.

## Scoped delivery tags

The following paired tags can target a phrase or word in supported models such as S3 Pro and Drama:

`<whisper>...</whisper>` `<emphasis>...</emphasis>` `<soft>...</soft>` `<fast>...</fast>` `<slow>...</slow>` `<stress>...</stress>` `<forceful>...</forceful>`

Example:

```text
I'm fine. Really. <whisper>Go on without me.</whisper>
```

Keep scopes short. Scoped soft or whispering delivery may counteract breathy effects.

## Parenthesized vocalizations

The supplied reference reports these experimental cues with half-width parentheses:

`(break)` `(long-break)` `(breath)` `(laugh)` `(cough)` `(lip-smacking)` `(sigh)`

The reference reports that full-width forms such as `（breath）` may be treated as ordinary text. Some cues were reported as inconsistent.

## Phonemes and speaker markers

For a short word that is repeatedly mispronounced, Fish Audio's phoneme form may be used. Chinese uses tone-number pinyin:

```text
<|phoneme_start|>gong1<|phoneme_end|><|phoneme_start|>cheng2<|phoneme_end|>
```

The source reference gives CMU ARPAbet for English, for example `<|phoneme_start|>EH1 N JH AH0 N IH1 R<|phoneme_end|>`.

Multi-speaker requests can use `<|speaker:0|>` and `<|speaker:1|>` in text with an array of `reference_ids`. QQ Bot Suite currently exposes a single `voice` value, so this multi-speaker request form is not available through `qq_voice_say`.

## Reported effects and caveats

The supplied Skill reports these local measurements for one setup. They illustrate tradeoffs rather than guaranteed Fish Audio outputs.

| Text form | Reported observation |
| --- | --- |
| No tag | Baseline clarity, with `harm` around 0.82. |
| `[breathy]` or `[very breathy]` | Mild breathiness, reported as variable. |
| `[panting]` or `[moaning]` | Stronger breathy effect, with reduced voiced clarity. |
| `[gasping]` | Strong effect, but reported F0 rose above 420 Hz in the sample. |
| `[breathy][moaning]` or `[panting][moaning]` | Very strong effect, with high unvoiced proportion and less intelligible words. |
| `[soft][breathy]`, `<soft>...` or `[whispering][breathy]` | Reported to counteract the breathy effect. |
| `(breath)` | Mild effect in the supplied test. |
| Full-width `（breath）` | Reported not to act as a vocal cue in the supplied test. |

The source uses `harm` as a rough periodicity measure, `hf` as high-frequency energy ratio, `unv` as the share of unvoiced frames, and `F0` as median voiced pitch. These are audio-analysis metrics. The QQ Bot Suite does not calculate them or select takes by these metrics.

Practical rules:

1. Put one primary emotion at the beginning of a short phrase.
2. Keep phrases short when tag effect matters. Long text can dilute a tag.
3. Avoid conflicting or stacked tags unless the user specifically requests an experimental voice effect.
4. Use `[gasping]` sparingly because it may sound unusually high-pitched.
5. Prefer a known anchor to an elaborate invented tag description.

For specific breathy/panting voice patterns and example lines, see [breathy and moaning recipe](recipes.md#breathy-and-moaning-delivery).
