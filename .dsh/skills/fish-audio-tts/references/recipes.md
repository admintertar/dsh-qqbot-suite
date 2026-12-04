# Fish Audio TTS scenario recipes

These examples guide the text sent through `qq_voice_say`. They do not turn the tool into a batch renderer.

## Conversational emotion

Use one emotion that matches the meaning and keep it at the start of its phrase.

```text
[happy] 欢迎回来，今天想先做哪一件？
[empathetic] 我明白那种被卡住的感觉。
[confident] 这件事我来处理，半小时后给你结果。
```

Do not add emotion tags to ordinary replies unless the user wants expressive speech or the context clearly benefits from it.

## Long narration

For narration longer than a short paragraph, split at natural sentence boundaries and keep each utterance concise. Repeat a suitable tag when the emotional tone changes or a new phrase needs its own cue.

```text
[calm] 那年冬天特别冷，屋檐下挂满冰凌。
[nostalgic] 我坐在旧木桌边，听见门外的脚步声。
[moved] 门被推开，你肩上落满了雪。
```

QQ Bot Suite makes one TTS request per `qq_voice_say` call. It does not generate each line separately, normalize segment loudness, remove silence, or assemble a long-form audio book.

## Emotional progression

Use a new tag at the start of each short sentence instead of stacking opposite tags on one phrase.

```text
[happy] 我拿到那个名额了！
[uncertain] 不过……要去外地。
[sad] 我会想这里的人。
[hopeful] 但这也是个机会。
[determined] 我会把它做好。
```

## Whisper and close-mic delivery

Use `[whispering]` only when whispering is requested. The supplied Skill reports that whispering can substantially reduce loudness. The current QQ Bot Suite tool supports `speed`, but does not expose Fish Audio `volume`, so it cannot apply that reference's suggested volume compensation.

```text
[whispering] 靠近一点……我不想让别人听见。
```

## Breathy and moaning delivery

Use this style only when the user explicitly asks for a breathy, panting, or moaning voice. The supplied reference reports that the vocal effect depends on both the tag and the shape of the text. Sustained vowel-like vocalizations such as “嗯……啊……哈……” tend to produce a more audible breathy effect than ordinary sentences. Keep any actual spoken words understandable and do not add intimate performance to ordinary conversation.

The examples below illustrate increasing intensity. Choose the least intense form that meets the request.

```text
[breathy] 嗯……别……
[moaning] 嗯……啊……不要……
[panting] 哈……[break] 哈……[break] 嗯……慢一点……
```

The supplied local measurements reported `[breathy]` as milder and less consistent, `[moaning]` as a stronger but comparatively balanced effect, and `[panting]` as stronger breathiness. `[gasping]` was reported to raise pitch substantially, so reserve it for a short gasp. Stacking `[breathy][moaning]` or `[panting][moaning]` can make the words difficult to understand. Avoid combining breathy effects with `[soft tone]`, `<soft>`, or `[whispering]` because they may counteract one another.

Use tags at the start of each short phrase when the passage is long. Keep the text itself proportional to the requested effect. More text and more tags do not guarantee a stronger result.

The tool does not expose Fish Audio `volume` or `temperature`, repeated takes, target metrics, or automatic best-of-N selection. Whispering and some breathy delivery can reduce loudness, and this tool cannot automatically compensate or select the best take. Do not claim a take was objectively selected.

## Pronunciation

Preserve names and wording. If a short word is repeatedly mispronounced, apply the phoneme marker to that word only, using the guidance in [tag reference](tags.md).

## Numbers and dates

Write numeric content in the form that best conveys the intended spoken reading. Keep identifiers, amounts, units, dates, and decimals unambiguous. The QQ Bot Suite tool does not expose Fish Audio's `normalize` or `language` controls, so do not claim a specific normalization mode is set.

## Multilingual text

Keep the configured voice unless the user requests a different voice. Write mixed-language text clearly and avoid adding an unsupported `language` option. The tool currently does not expose a language parameter.
