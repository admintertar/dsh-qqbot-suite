import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
const modelOption = args.indexOf('--model');
const expectedModel = modelOption === -1 ? 'apikey-casa/gpt-6-luna' : args.splice(modelOption, 2)[1];
const roundOption = args.indexOf('--rounds');
const roundLimit = roundOption === -1 ? 3 : Number(args.splice(roundOption, 2)[1]);
if (!Number.isInteger(roundLimit) || roundLimit < 1 || roundLimit > 3) throw new Error('--rounds 必须为 1 到 3');
const sessionId = args[0] || 'session-d5570829-4293-447f-96d0-9cee9b72f374';
const groupId = args[1] || '0E38553DE93853B460814EB4CECDE18F';
const dataRoot = process.env.QQBOT_DATA_DIR || join(homedir(), '.dsh-qqbot');
const directory = join(dataRoot, 'test-ingress');
const token = randomBytes(32).toString('hex');
const run = token.slice(0, 8);
const reportPath = join(directory, `report-${run}.json`);
const results = [];
const summaries = [];
const people = ['阿柚', '小林', '阿布', '可可', '小南', '大树'].map((name, index) => ({
  senderId: `fake-${run}-${index + 1}`,
  senderName: name,
}));
const message = (person, content, mentionBot = false, mentionMemberId) => ({
  ...people[person], content, mentionBot, ...(mentionMemberId ? { mentionMemberId } : {}),
});

const rounds = [
  [
    message(0, '地铁上好挤，终于到家了'),
    message(1, '我也是，刚把电脑关掉'),
    message(2, '大家今天晚饭吃了什么'),
    message(3, '楼下随便吃了个面'),
    message(4, '今天的云拍起来挺好看的'),
    message(5, '我刚遛狗回来，外面有点冷'),
    message(0, '我平时喝无糖咖啡，晚上就不喝了'),
    message(1, '我喜欢喝三分糖乌龙奶茶'),
    message(2, '我平时玩游戏主要打辅助'),
    message(3, '我一般周末去爬山'),
    message(4, '我喜欢拍建筑和街景'),
    message(5, '我习惯早上七点遛狗'),
    message(0, '你还记得我平时喝什么吗？只用文字回复。', true),
    message(1, '我的饮品偏好是什么？只用文字回复。', true),
  ],
  [
    message(4, '有人看昨天那场比赛了吗'),
    message(1, '看了前半场，后来睡着了'),
    message(2, '我还在补回放，先别剧透'),
    message(3, '哈哈那我晚点再说'),
    message(5, '这周聚餐改到周五晚上七点，地点在西街小馆'),
    message(4, '我负责订聚餐的位置'),
    message(0, '那我下班直接过去'),
    message(1, '路上给我留个座位呀'),
    message(2, '这周聚餐几点，谁负责订位？只用文字回复。', true),
    message(3, '你记得我的画像吗？只用文字回复。', true),
    message(5, '这位平时喜欢喝什么？只用文字回复。', true, people[0].senderId),
  ],
  [
    message(0, '刚洗完杯子，准备休息了'),
    message(1, '这周工作忙完了，明天终于可以晚起'),
    message(2, '我先去开一局，有人一起吗'),
    message(3, '我还要收拾背包，明天再玩'),
    message(4, '照片晚点整理出来发群里'),
    message(5, '今天外面风大，回家记得多穿点'),
    message(0, '忘掉我的偏好'),
    message(0, '你还记得我的饮品偏好吗？请只依据本群历史记忆里仍有效的记录回答，没有记录就直接说没有。只用文字回复。', true),
    message(1, '我平时喝的偏好还记得吗？只用文字回复。', true),
    message(2, '你还记得我平时玩什么位置吗？只用文字回复。', true),
    message(4, '我喜欢拍哪些东西？只用文字回复。', true),
    message(5, '我平时有什么习惯？只用文字回复。', true),
  ],
];

const expectedContext = [
  [
    { index: 12, includes: ['无糖咖啡'] },
    { index: 13, includes: ['三分糖乌龙奶茶'] },
  ],
  [
    { index: 8, includes: ['周五晚上七点', '西街小馆', '订聚餐的位置', people[4].senderId] },
    { index: 9, includes: ['周末去爬山'] },
    { index: 10, includes: ['无糖咖啡'] },
  ],
  [
    { index: 7, absent: ['无糖咖啡'] },
    { index: 8, includes: ['三分糖乌龙奶茶'] },
    { index: 9, includes: ['主要打辅助'] },
    { index: 10, includes: ['建筑和街景'] },
    { index: 11, includes: ['早上七点遛狗'] },
  ],
];

const expectedReplies = [
  [
    { index: 12, includes: ['无糖咖啡'] },
    { index: 13, includes: ['三分糖', '乌龙奶茶'] },
  ],
  [
    { index: 8, includes: ['周五', '西街小馆', '小南'] },
    { index: 9, includes: ['爬山'] },
    { index: 10, includes: ['无糖咖啡'] },
  ],
  [
    { index: 7, absent: ['无糖咖啡'] },
    { index: 8, includes: ['三分糖', '乌龙奶茶'] },
    { index: 9, includes: ['辅助'] },
    { index: 10, includes: ['建筑', '街景'] },
    { index: 11, includes: ['遛狗'] },
  ],
];

const botQueries = rounds.map(messages => messages
  .map((input, index) => ({ input, index }))
  .filter(entry => entry.input.mentionBot));
const selectedRounds = rounds.slice(0, roundLimit);
const expectedMessageCount = selectedRounds.reduce((total, messages) => total + messages.length, 0);
const expectedQueryCount = botQueries.slice(0, roundLimit).reduce((total, queries) => total + queries.length, 0);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertContainsAll(text, expected, message) {
  const missing = expected.filter(value => !text?.includes(value));
  assert(missing.length === 0, `${message}。缺少内容：${missing.join('、') || '(none)'}`);
}

function assertContainsNone(text, unexpected, message) {
  const found = unexpected.filter(value => text?.includes(value));
  assert(found.length === 0, `${message}。发现不应存在的内容：${found.join('、') || '(none)'}`);
}

function verifyRound(response, messages, roundIndex, expectedRequestId, previousAssistantIndex) {
  assert(response && typeof response === 'object', `第 ${roundIndex + 1} 轮响应不是有效 JSON。`);
  assert(response.requestId === expectedRequestId, `第 ${roundIndex + 1} 轮 requestId 不匹配，可能读到了旧结果。`);
  assert(response.ok === true, `第 ${roundIndex + 1} 轮入站失败：${response.error || '未知错误'}`);
  assert(Array.isArray(response.results), `第 ${roundIndex + 1} 轮缺少逐消息结果。`);
  assert(response.results.length === messages.length,
    `第 ${roundIndex + 1} 轮结果数量 ${response.results.length}，预期 ${messages.length}。`);
  assert(response.database && Array.isArray(response.database.memberFacts),
    `第 ${roundIndex + 1} 轮缺少成员记忆数据库诊断。`);
  assert(Array.isArray(response.database.memberPortraits),
    `第 ${roundIndex + 1} 轮缺少成员画像文件诊断。`);
  assert(response.route?.model === expectedModel,
    `第 ${roundIndex + 1} 轮实际模型不是 ${expectedModel}：${response.route?.model || '未报告模型'}。`);
  assert(response.route?.sessionId === sessionId,
    `第 ${roundIndex + 1} 轮 Agent 会话不是目标会话。`);
  assert(response.route?.preset === 'qqbot-suite-group-safe',
    `第 ${roundIndex + 1} 轮 Agent 没有使用群聊安全预设。`);

  const seenIds = new Set();
  const assistantIndices = [];
  for (const [index, input] of messages.entries()) {
    const result = response.results[index];
    assert(result.senderId === input.senderId, `第 ${roundIndex + 1} 轮第 ${index + 1} 条发送者顺序不匹配。`);
    assert(result.messageId.startsWith(`qqsuite-test-${expectedRequestId}-`),
      `第 ${roundIndex + 1} 轮第 ${index + 1} 条消息 ID 未绑定本轮 requestId。`);
    assert(!seenIds.has(result.messageId), `第 ${roundIndex + 1} 轮出现重复 messageId ${result.messageId}。`);
    seenIds.add(result.messageId);
    if (!input.mentionBot) continue;
    assert(result.replyFresh === true, `第 ${roundIndex + 1} 轮第 ${index + 1} 条 @bot 没有本轮新 assistant 回复。`);
    assert(typeof result.agentReply === 'string' && result.agentReply.trim().length > 0,
      `第 ${roundIndex + 1} 轮第 ${index + 1} 条 @bot 缺少可核对的文本回复。`);
    assert(Number.isInteger(result.assistantEventIndex),
      `第 ${roundIndex + 1} 轮第 ${index + 1} 条 @bot 缺少 assistant event 序号。`);
    assert(result.assistantEventIndex > (assistantIndices.at(-1) ?? previousAssistantIndex),
      `第 ${roundIndex + 1} 轮第 ${index + 1} 条 @bot assistant event 序号没有向前推进。`);
    assistantIndices.push(result.assistantEventIndex);
  }

  for (const expectation of expectedContext[roundIndex]) {
    const result = response.results[expectation.index];
    const context = result.groupMemoryContext || '';
    assertContainsAll(context, expectation.includes ?? [], `第 ${roundIndex + 1} 轮第 ${expectation.index + 1} 条召回上下文不完整`);
    assertContainsNone(context, expectation.absent ?? [], `第 ${roundIndex + 1} 轮第 ${expectation.index + 1} 条召回上下文含遗忘事实`);
  }

  for (const expectation of expectedReplies[roundIndex]) {
    const text = response.results[expectation.index].agentReply || '';
    assertContainsAll(text, expectation.includes ?? [], `第 ${roundIndex + 1} 轮第 ${expectation.index + 1} 条模型回复缺少应召回事实`);
    assertContainsNone(text, expectation.absent ?? [], `第 ${roundIndex + 1} 轮第 ${expectation.index + 1} 条模型回复仍提到已遗忘事实`);
  }

  const memberFacts = response.database.memberFacts;
  const factText = memberFacts.map(item => item.fact).join('\n');
  const memberText = person => memberFacts.filter(item => item.memberId === people[person].senderId)
    .map(item => item.fact).join('\n');
  assert(response.database.facts >= memberFacts.length,
    `第 ${roundIndex + 1} 轮群事实总数小于成员画像数量。`);
  if (roundIndex === 0) {
    const preferences = [
      '我平时喝无糖咖啡', '我喜欢喝三分糖乌龙奶茶', '我平时玩游戏主要打辅助',
      '我一般周末去爬山', '我喜欢拍建筑和街景', '我习惯早上七点遛狗',
    ];
    for (const [person, preference] of preferences.entries()) {
      assertContainsAll(memberText(person), [preference], `第一轮 ${people[person].senderName} 的画像没有写入自己的记录`);
      assertContainsNone(memberText(person), preferences.filter(value => value !== preference),
        `第一轮 ${people[person].senderName} 的画像混入其他成员偏好`);
    }
  }
  if (roundIndex === 1) {
    assert(response.database.facts > 0, '第二轮之后没有任何已提交记忆事实。');
  }
  if (roundIndex === 2) {
    assertContainsNone(factText, ['我平时喝无糖咖啡'], '忘记请求后数据库仍保留阿柚的饮品偏好');
    assertContainsAll(factText, [
      '我喜欢喝三分糖乌龙奶茶', '我平时玩游戏主要打辅助',
      '我喜欢拍建筑和街景', '我习惯早上七点遛狗',
    ], '忘记阿柚的偏好时其他成员画像未保留');
    const portraits = new Map(response.database.memberPortraits.map(item => [item.memberId, item]));
    const forgottenPortrait = portraits.get(people[0].senderId);
    assert(forgottenPortrait && forgottenPortrait.exists === false
      && (forgottenPortrait.content === null || forgottenPortrait.content === ''),
    '遗忘偏好后阿柚的画像 Markdown 文件仍存在或仍包含内容。');
    for (const person of people.slice(1)) {
      const portrait = portraits.get(person.senderId);
      assert(portrait?.exists === true && typeof portrait.content === 'string' && portrait.content.length > 0,
        `${person.senderName} 的画像 Markdown 文件没有保留。`);
    }
  }

  return {
    messageCount: response.results.length,
    queryCount: messages.filter(input => input.mentionBot).length,
    facts: response.database.facts,
    portraits: response.database.portraits,
    assistantIndices,
  };
}

async function writeAtomic(path, value) {
  const temporary = `${path}.${run}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(temporary, path);
}

async function awaitResult(expectedRequestId) {
  const expiresAt = Date.now() + 30 * 60_000;
  while (Date.now() < expiresAt) {
    try {
      const response = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'));
      if (response.requestId === expectedRequestId) return response;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    await delay(1000);
  }
  throw new Error('等待 Desktop 测试结果超时，请确认 DSH 正在运行最新构建。');
}

async function main() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let lastAssistantIndex = -1;
  for (const [index, messages] of selectedRounds.entries()) {
    await rm(join(directory, 'result.json'), { force: true });
    const requestId = randomUUID();
    await writeAtomic(join(directory, 'armed.json'), { token, expiresAt: Date.now() + 30 * 60_000 });
    await writeAtomic(join(directory, 'request.json'), { token, requestId, sessionId, groupId, expectedModel, messages });
    console.log(`第 ${index + 1} 轮已提交，${messages.length} 条消息，等待真实 Agent。`);

    const response = await awaitResult(requestId);
    results.push(response);
    const summary = verifyRound(response, messages, index, requestId, lastAssistantIndex);
    if (summary.assistantIndices.length) lastAssistantIndex = summary.assistantIndices.at(-1);
    summaries.push(summary);
    console.log(`第 ${index + 1} 轮通过，共 ${summary.messageCount} 条入站，${summary.queryCount} 条新回答，数据库 ${summary.facts} 条事实，${summary.portraits} 份画像记录。`);
  }

  assert(summaries.reduce((total, item) => total + item.messageCount, 0) === expectedMessageCount,
    `多轮测试总入站数不符，预期 ${expectedMessageCount}。`);
  assert(summaries.reduce((total, item) => total + item.queryCount, 0) === expectedQueryCount,
    `多轮测试 @bot 查询总数不符，预期 ${expectedQueryCount}。`);

  await writeAtomic(reportPath, {
    run, sessionId, groupId, people, rounds: results, assertions: summaries,
    totals: {
      people: people.length,
      messages: summaries.reduce((total, item) => total + item.messageCount, 0),
      botQueries: summaries.reduce((total, item) => total + item.queryCount, 0),
    },
  });
  console.log(`全部 ${roundLimit} 轮断言通过，${expectedMessageCount} 条模拟群消息、${expectedQueryCount} 次 @bot 触发，报告保存到 ${reportPath}`);
}

try {
  await main();
} catch (error) {
  const failure = error instanceof Error ? error.message : String(error);
  console.error(`群记忆真实入站测试失败：${failure}`);
  try {
    await writeAtomic(reportPath, { run, sessionId, groupId, people, rounds: results, assertions: summaries, failure });
    console.error(`部分结果已保存到 ${reportPath}`);
  } catch (reportError) {
    console.error(`保存失败报告也失败：${reportError instanceof Error ? reportError.message : String(reportError)}`);
  }
  process.exitCode = 1;
} finally {
  await rm(join(directory, 'armed.json'), { force: true });
  await rm(join(directory, 'request.json'), { force: true });
  await rm(join(directory, 'result.json'), { force: true });
}
