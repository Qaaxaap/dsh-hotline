/**
 * 唤醒词 → KWS token 生成/校验行为测试（src/wake-words.ts）。
 *
 * 运行：node --test test/wake-words.test.mjs
 *
 * 用真实模型 tokens.txt 的 263 个 token（ModelScope 仓库 data/lang_phone/tokens.txt，
 * SHA 2d3f3231…）做严格对照：11 个模型示例词的 token 序列、j/q/x 的 ü→u 归一化（带调）、
 * n/l 保留 ü、嗯→ń 特例、拒绝原因码、OOV 拒绝与关键词行格式。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  KWS_KEYWORD_SCORE,
  KWS_KEYWORD_THRESHOLD,
  WAKE_NAME_MAX_CHARS,
  buildKeywordsBuf,
  formatKeywordLine,
  generateWakeTokens,
  parseTokensTxt,
  precheckWakeName,
  validateWakeName,
} from '../src/wake-words.ts'

// 模型 tokens.txt 的真实 token 集合（第 1 列；顺序与模型一致，共 263 项）。
const MODEL_TOKENS = [
  '<blk>', '<sos/eos>', '<unk>', 'AA0', 'AA1', 'AA2', 'AE0', 'AE1', 'AE2', 'AH0', 'AH1', 'AH2', 'AO0', 'AO1', 'AO2',
  'AW0', 'AW1', 'AW2', 'AY0', 'AY1', 'AY2', 'B', 'CH', 'D', 'DH', 'EH0', 'EH1', 'EH2', 'ER0', 'ER1', 'ER2', 'EY0',
  'EY1', 'EY2', 'F', 'G', 'HH', 'IH0', 'IH1', 'IH2', 'IY0', 'IY1', 'IY2', 'JH', 'K', 'L', 'M', 'N', 'NG', 'OW0',
  'OW1', 'OW2', 'OY0', 'OY1', 'OY2', 'P', 'R', 'S', 'SH', 'T', 'TH', 'UH0', 'UH1', 'UH2', 'UW0', 'UW1', 'UW2', 'V',
  'W', 'Y', 'Z', 'ZH', 'a', 'ai', 'an', 'ang', 'ao', 'b', 'c', 'ch', 'd', 'e', 'ei', 'en', 'eng', 'er', 'f', 'g', 'h',
  'hm', 'i', 'ia', 'ian', 'iang', 'iao', 'ie', 'in', 'ing', 'iu', 'ià', 'iàn', 'iàng', 'iào', 'iá', 'ián', 'iáng',
  'iáo', 'iè', 'ié', 'iòng', 'ióng', 'iù', 'iú', 'iā', 'iān', 'iāng', 'iāo', 'iē', 'iě', 'iōng', 'iū', 'iǎ', 'iǎn',
  'iǎng', 'iǎo', 'iǒng', 'iǔ', 'j', 'k', 'l', 'm', 'n', 'o', 'ong', 'ou', 'p', 'q', 'r', 's', 'sh', 't', 'u', 'ua',
  'uai', 'uan', 'uang', 'ue', 'ui', 'un', 'uo', 'uà', 'uài', 'uàn', 'uàng', 'uá', 'uái', 'uán', 'uáng', 'uè', 'ué',
  'uì', 'uí', 'uò', 'uó', 'uā', 'uāi', 'uān', 'uāng', 'uē', 'uě', 'uī', 'uō', 'uǎ', 'uǎi', 'uǎn', 'uǎng', 'uǐ', 'uǒ',
  'w', 'x', 'y', 'z', 'zh', 'à', 'ài', 'àn', 'àng', 'ào', 'á', 'ái', 'án', 'áng', 'áo', 'è', 'èi', 'èn', 'èng', 'èr',
  'é', 'éi', 'én', 'éng', 'ér', 'ì', 'ìn', 'ìng', 'í', 'ín', 'íng', 'ò', 'òng', 'òu', 'ó', 'óng', 'óu', 'ù', 'ùn', 'ú',
  'ún', 'üè', 'üě', 'ā', 'āi', 'ān', 'āng', 'āo', 'ē', 'ēi', 'ēn', 'ēng', 'ě', 'ěi', 'ěn', 'ěng', 'ěr', 'ī', 'īn', 'īng',
  'ń', 'ň', 'ō', 'ōng', 'ōu', 'ū', 'ūn', 'ǎ', 'ǎi', 'ǎn', 'ǎng', 'ǎo', 'ǐ', 'ǐn', 'ǐng', 'ǒ', 'ǒng', 'ǒu', 'ǔ', 'ǔn',
  'ǘ', 'ǚ', 'ǜ', 'ǹ', 'ḿ',
]
const TOKEN_SET = new Set(MODEL_TOKENS)

// 11 个示例词：前 8 个来自模型仓库 test_wavs/keywords.txt，后 3 个为调研阶段用 TTS 验证过的常用唤醒词。
const EXPECTED = {
  文森特卡索: 'w én s ēn t è k ǎ s uǒ',
  周望军: 'zh ōu w àng j ūn',
  朱丽楠: 'zh ū l ì n án',
  蒋友伯: 'j iǎng y ǒu b ó',
  女儿: 'n ǚ ér',
  法国: 'f ǎ g uó',
  见面会: 'j iàn m iàn h uì',
  落实: 'l uò sh í',
  小爱同学: 'x iǎo ài t óng x ué',
  你好问问: 'n ǐ h ǎo w èn w èn',
  小艺小艺: 'x iǎo y ì x iǎo y ì',
}

test('tokens 夹具与真实 tokens.txt 对齐：263 项，含 ń/ǚ/üè/ué/ùn，不含 ǹg', () => {
  assert.equal(MODEL_TOKENS.length, 263)
  assert.equal(TOKEN_SET.size, 263)
  for (const t of ['ń', 'ň', 'ǹ', 'ḿ', 'ǚ', 'üè', 'ué', 'ùn', 'zh', 'x', 'iǎo']) assert.ok(TOKEN_SET.has(t), t)
  assert.ok(!TOKEN_SET.has('ǹg'), 'tokens.txt 没有 ǹg（嗯 的 pinyin-pro 输出必须特例处理）')
})

test('parseTokensTxt：取首列，容忍 BOM、CRLF 与空行', () => {
  const set = parseTokensTxt('\uFEFF<blk> 0\r\nAA0 3\r\n\r\nń 238\r\n  zh 182  \r\n')
  assert.deepEqual([...set].sort(), ['<blk>', 'AA0', 'zh', 'ń'].sort())
  assert.equal(parseTokensTxt('').size, 0)
})

test('11 个示例词生成与模型 keywords 完全一致的 token 序列', () => {
  for (const [word, expectedTokens] of Object.entries(EXPECTED)) {
    const res = validateWakeName(word, TOKEN_SET)
    assert.equal(res.ok, true, `${word} 应通过校验：${JSON.stringify(res)}`)
    assert.equal(res.tokens.join(' '), expectedTokens, word)
    assert.equal(res.keyword, `${expectedTokens} :1.0 #0.25 @${word}`, word)
    assert.deepEqual(res.tokens, expectedTokens.split(' '))
    for (const t of res.tokens) assert.ok(TOKEN_SET.has(t), `${word} 的 token ${t} 不在 tokens.txt`)
  }
})

test('j/q/x 后的 ü 归一化为 u/ū/ú/ǔ/ù（保留声调）', () => {
  const cases = {
    去: 'q ù',
    学: 'x ué',
    角色: 'j ué s è',
    需要: 'x ū y ào',
    军训: 'j ūn x ùn',
    群众: 'q ún zh òng',
    小区: 'x iǎo q ū',
    旅行: 'l ǚ x íng',
  }
  for (const [word, expected] of Object.entries(cases)) {
    const res = validateWakeName(word, TOKEN_SET)
    assert.equal(res.ok, true, `${word} 应通过：${JSON.stringify(res)}`)
    assert.equal(res.tokens.join(' '), expected, word)
  }
  // 关键区别：去(qù) 的韵母映射为 ù；但 n/l 后的 ü 必须保留（女 nǚ / 略 lüè / 绿 lǜ）。
  const nv = validateWakeName('女', TOKEN_SET)
  assert.deepEqual(nv.tokens, ['n', 'ǚ'])
  assert.notEqual(nv.tokens[1], 'ù')
  const lve = validateWakeName('略', TOKEN_SET)
  assert.deepEqual(lve.tokens, ['l', 'üè'])
  const lv = validateWakeName('绿', TOKEN_SET)
  assert.deepEqual(lv.tokens, ['l', 'ǜ'])
})

test('n/l 保留 ü；云/月 等整体认读音节沿用模型 token', () => {
  const cases = {
    女儿: 'n ǚ ér',
    绿: 'l ǜ',
    略: 'l üè',
    云: 'y ún',
    月: 'y uè',
    呣: 'ḿ',
  }
  for (const [word, expected] of Object.entries(cases)) {
    const res = validateWakeName(word, TOKEN_SET)
    assert.equal(res.ok, true, word)
    assert.equal(res.tokens.join(' '), expected, word)
  }
})

test('嗯 特例：pinyin-pro 的 ǹg 映射为 token ń；不再产生 OOV', () => {
  const one = validateWakeName('嗯', TOKEN_SET)
  assert.equal(one.ok, true, JSON.stringify(one))
  assert.deepEqual(one.tokens, ['ń'])
  assert.equal(one.keyword, 'ń :1.0 #0.25 @嗯')
  const two = validateWakeName('嗯嗯', TOKEN_SET)
  assert.equal(two.ok, true)
  assert.deepEqual(two.tokens, ['ń', 'ń'])
  for (const t of [...one.tokens, ...two.tokens]) assert.ok(TOKEN_SET.has(t))
})

test('长度边界：1–12 个汉字接受，13 个拒绝 too_long', () => {
  assert.equal(WAKE_NAME_MAX_CHARS, 12)
  const twelve = '小爱同学小爱同学小爱同学'
  assert.equal([...twelve].length, 12)
  assert.equal(validateWakeName(twelve, TOKEN_SET).ok, true)
  const thirteen = `${twelve}小`
  assert.equal([...thirteen].length, 13)
  const res = validateWakeName(thirteen, TOKEN_SET)
  assert.equal(res.ok, false)
  assert.equal(res.code, 'too_long')
  assert.equal(validateWakeName('我', TOKEN_SET).ok, true)
})

test('拒绝原因码：空串/空白 empty；英文/数字/标点/空白 non_chinese', () => {
  const emptyCases = ['', '   ', '\t\n']
  for (const name of emptyCases) {
    const res = validateWakeName(name, TOKEN_SET)
    assert.equal(res.ok, false, JSON.stringify(name))
    assert.equal(res.code, 'empty', JSON.stringify(name))
  }
  const nonChinese = ['hello', 'HELLO', '小D', 'D', '123', '小123', 'Hi', '·', '，', '小 爱', ' 你好', '嗯!']
  for (const name of nonChinese) {
    const res = validateWakeName(name, TOKEN_SET)
    assert.equal(res.ok, false, JSON.stringify(name))
    assert.equal(res.code, 'non_chinese', JSON.stringify(name))
    assert.ok(res.char !== undefined, JSON.stringify(name))
    assert.ok(res.index !== undefined, JSON.stringify(name))
  }
  // 错误定位：小D 的第 2 个码点是 D。
  const xiaoD = validateWakeName('小D', TOKEN_SET)
  assert.equal(xiaoD.char, 'D')
  assert.equal(xiaoD.index, 1)
})

test('拒绝原因码：CJK 但无法转拼音 → unconvertible（不进入 OOV 校验）', () => {
  // 乥（U+4E65）在 U+4E00–U+9FFF 内，但 pinyin-pro 无法转换（返回原字符）。
  const res = validateWakeName('乥', TOKEN_SET)
  assert.equal(res.ok, false)
  assert.equal(res.code, 'unconvertible')
  assert.equal(res.char, '乥')
  assert.equal(res.index, 0)
  const mixed = validateWakeName('小乥', TOKEN_SET)
  assert.equal(mixed.ok, false)
  assert.equal(mixed.code, 'unconvertible')
  assert.equal(mixed.char, '乥')
  assert.equal(mixed.index, 1)
})

test('OOV 严格拒绝：缺失 token 时返回 oov_token 与定位信息（Set 与数组均支持）', () => {
  // 缺 zh：周望军 的第一个声母 zh 不可用。
  const noZh = new Set(MODEL_TOKENS.filter((t) => t !== 'zh'))
  const r1 = validateWakeName('周望军', noZh)
  assert.equal(r1.ok, false)
  assert.equal(r1.code, 'oov_token')
  assert.equal(r1.token, 'zh')
  assert.equal(r1.char, '周')
  assert.equal(r1.index, 0)

  // 缺 ń：嗯 的特例 token 也必须真实存在于 tokens.txt。
  const noN = MODEL_TOKENS.filter((t) => t !== 'ń')
  const r2 = validateWakeName('嗯', noN)
  assert.equal(r2.ok, false)
  assert.equal(r2.code, 'oov_token')
  assert.equal(r2.token, 'ń')
  assert.equal(r2.char, '嗯')
  assert.equal(r2.index, 0)

  // 缺 ǎo：你好 的 好 韵母不可用（第 2 个码点）。
  const noAo = new Set(MODEL_TOKENS.filter((t) => t !== 'ǎo'))
  const r3 = validateWakeName('你好', noAo)
  assert.equal(r3.ok, false)
  assert.equal(r3.code, 'oov_token')
  assert.equal(r3.token, 'ǎo')
  assert.equal(r3.char, '好')
  assert.equal(r3.index, 1)

  // 生成结果里的每个 token 必须在集合里：反过来，只要集合是真实 tokens.txt，就不会 OOV。
  for (const word of Object.keys(EXPECTED)) {
    const res = generateWakeTokens(word, MODEL_TOKENS)
    assert.equal(res.ok, true, word)
    assert.ok(res.tokens.every((t) => TOKEN_SET.has(t)), word)
  }
})

test('generateWakeTokens 不传 tokens 时只做语法/拼音转换；validateWakeName 必须做 OOV 校验', () => {
  const noCheck = generateWakeTokens('小爱同学')
  assert.equal(noCheck.ok, true)
  assert.equal(noCheck.tokens.join(' '), 'x iǎo ài t óng x ué')
  const withCheck = generateWakeTokens('小爱同学', TOKEN_SET)
  assert.deepEqual(withCheck, noCheck)
  const rejected = validateWakeName('小爱同学', new Set())
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'oov_token')
  assert.equal(rejected.token, 'x')
})

test('precheckWakeName 不需 tokens 即可判定空/过长/非汉字；合法词返回 null', () => {
  assert.equal(precheckWakeName('小爱同学'), null)
  assert.equal(precheckWakeName('').code, 'empty')
  assert.equal(precheckWakeName('   ').code, 'empty')
  assert.equal(precheckWakeName('hello').code, 'non_chinese')
  assert.equal(precheckWakeName('小爱同学小爱同学小爱同学小').code, 'too_long')
})

test('formatKeywordLine：默认 :1.0 #0.25；支持自定义 boost/threshold 并规范数值格式', () => {
  assert.equal(KWS_KEYWORD_SCORE, 1.0)
  assert.equal(KWS_KEYWORD_THRESHOLD, 0.25)
  assert.equal(formatKeywordLine(['zh', 'ōu'], '周望军'), 'zh ōu :1.0 #0.25 @周望军')
  assert.equal(formatKeywordLine(['zh', 'ōu'], '周望军', { score: 2, threshold: 0.5 }), 'zh ōu :2.0 #0.5 @周望军')
  assert.equal(formatKeywordLine(['zh', 'ōu'], '周望军', { score: 1.5, threshold: 0.333 }), 'zh ōu :1.5 #0.333 @周望军')
})

test('buildKeywordsBuf：按序生成、去重、无效词进 rejected，size 为 UTF-8 字节数', () => {
  const names = ['小爱同学', 'HELLO', '周望军', '乥', '小爱同学', '', '嗯']
  const built = buildKeywordsBuf(names, TOKEN_SET)
  assert.deepEqual(built.keywords, ['小爱同学', '周望军', '嗯'])
  assert.deepEqual(built.entries.map((e) => e.name), ['小爱同学', '周望军', '嗯'])
  assert.equal(
    built.buf,
    'x iǎo ài t óng x ué :1.0 #0.25 @小爱同学\n' + 'zh ōu w àng j ūn :1.0 #0.25 @周望军\n' + 'ń :1.0 #0.25 @嗯\n',
  )
  assert.equal(built.size, Buffer.byteLength(built.buf, 'utf8'))
  assert.ok(built.size > built.buf.length, '含中文 @display 与带调韵母，UTF-8 字节数必须大于 JS 字符数')
  assert.equal(built.rejected.length, 3)
  assert.deepEqual(
    built.rejected.map((r) => [r.name, r.code]),
    [
      ['HELLO', 'non_chinese'],
      ['乥', 'unconvertible'],
      ['', 'empty'],
    ],
  )
  // 重复名字只保留首次出现（HELLO 去重后仍在 rejected）。
  assert.equal((built.buf.match(/@小爱同学/g) ?? []).length, 1)
})

test('buildKeywordsBuf：全无效时 buf 为空、size 为 0（调用方据此不得启动 worker）', () => {
  const built = buildKeywordsBuf(['HELLO', '123', '乥'], TOKEN_SET)
  assert.deepEqual(built.keywords, [])
  assert.deepEqual(built.entries, [])
  assert.equal(built.buf, '')
  assert.equal(built.size, 0)
  assert.equal(built.rejected.length, 3)
  // OOV 词同样不得进入 buf。
  const oov = buildKeywordsBuf(['小爱同学'], new Set())
  assert.equal(oov.buf, '')
  assert.equal(oov.size, 0)
  assert.equal(oov.rejected[0].code, 'oov_token')
})
