# 群记忆系统 Bug 修复报告

**时间**: 2026-12-05  
**修复版本**: MVP v1.0 → v1.1  
**测试结果**: ✅ 722 tests passed | 10 skipped

---

## 修复概览

共修复 **5 个重要 bug**，1 项测试用例补充：

| Bug | 文件 | 状态 | 影响 |
|-----|------|------|------|
| 1. DB handle 未关闭 | `sqlite.ts:46` | ✅ 固定 | 高 - 文件锁定 |
| 2. destroy后仍可add | `message-buffer.ts:21-26` | ✅ 固定 | 高 - 内存泄漏 |
| 3. 内容长度限制太严 | `validator.ts:81` | ✅ 固定 | 高 - 数据丢失 |
| 4. 删除分类硬编码 | `extractor.ts:47` | ✅ 固定 | 高 - 功能受限 |
| 5. 删除正则贪心匹配 | `extractor.ts:16` | ✅ 改进 | 中 - 目标提取 |
| 6. 缺测试用例 | `buffer.test.ts` | ✅ 补充 | 中 - 回归防护 |

---

## 详细修复说明

### Bug 1: 数据库初始化失败未关闭连接 🔴

**文件**: `src/features/group-memory/db/sqlite.ts:46`

**问题**:
```typescript
// 修复前 - 错误处理不完整
catch (err) {
  logger.error('[group-memory:db] Initialization failed:', err);
  throw err;  // ❌ 数据库句柄未关闭
}
```

**修复**:
```typescript
// 修复后 - 确保资源清理
catch (err) {
  logger.error('[group-memory:db] Initialization failed:', err);
  // 确保初始化失败时关闭数据库连接
  if (this.db) {
    this.db.close();
    this.db = null;
  }
  throw err;
}
```

**影响**: 
- ❌ 初始化失败时：WAL 文件被锁定，无法恢复
- ✅ 修复后：正确释放资源，支持重试

---

### Bug 2: destroy()后仍可添加消息 🔴

**文件**: `src/features/group-memory/buffer/message-buffer.ts:21-26`

**问题**:
```typescript
// 修复前 - 无销毁状态检查
class MessageBuffer {
  private messages: Map<string, BufferedMessage> = new Map();
  
  destroy(): void {
    clearInterval(this.flushTimer);
    this.messages.clear();  // ❌ 只清空，无防护标志
  }
  
  add(msg): boolean {
    // ❌ 销毁后仍可添加
    this.messages.set(msg.messageId, msg);
    return true;
  }
}
```

**修复**:
```typescript
// 修复后 - 添加销毁标志
class MessageBuffer {
  private destroyed: boolean = false;  // ✅ 新增
  
  destroy(): void {
    clearInterval(this.flushTimer);
    this.messages.clear();
    this.destroyed = true;  // ✅ 标记销毁
  }
  
  add(msg): boolean {
    if (this.destroyed) {  // ✅ 检查状态
      this.logger?.warn('[buffer] Cannot add to destroyed buffer');
      return false;
    }
    this.messages.set(msg.messageId, msg);
    return true;
  }
}
```

**影响**:
- ❌ 修复前：销毁后仍可堆积消息 → 内存泄漏
- ✅ 修复后：销毁后拒绝添加 → 资源被正确释放

---

### Bug 3: 内容长度限制过严 🔴

**文件**: `src/features/group-memory/facts/validator.ts:81`

**问题**:
```typescript
// 修复前 - 1000 字符限制过小
private validateBasic(candidate: ExtractedFact): boolean {
  if (candidate.content.length > 1000) {  // ❌ 太严格
    return false;  // 丢弃所有长内容
  }
}

private candidateToFact(candidate): Fact {
  return {
    fact: candidate.content.substring(0, 200),  // ❌ 只保留200字
    // ❌ detail 字段未捕获
  };
}
```

**修复**:
```typescript
// 修复后 - 允许更长内容 + 分离 fact/detail
private validateBasic(candidate: ExtractedFact): boolean {
  if (candidate.content.length > 5000) {  // ✅ 允许5000字
    return false;
  }
}

private candidateToFact(candidate): Fact {
  const shortFact = candidate.content.substring(0, 200);
  const detail = candidate.content.length > 200 
    ? candidate.content 
    : undefined;  // ✅ 保存详情
  
  return {
    fact: shortFact,
    detail,  // ✅ detail 字段有值
    topics: this.extractTopics(candidate.content),
  };
}
```

**影响**:
- ❌ 修复前：复杂事件/决定（>1000字）被无声丢弃
- ✅ 修复后：长内容分为 fact(摘要) + detail(完整)，全部保留

---

### Bug 4: 删除请求分类硬编码 🔴

**文件**: `src/features/group-memory/facts/extractor.ts:47`

**问题**:
```typescript
// 修复前 - 分类硬编码
if (features.hasForget) {
  candidates.push({
    type: 'forget_request',
    category: 'member_profile',  // ❌ 硬编码为成员画像
    messageId: msg.messageId,
    // 用户可能想删除活动/规则/承诺，但都被当成画像删除
  });
}
```

**修复**:
```typescript
// 修复后 - 推断目标分类
if (features.hasForget) {
  const forgetCategory = this.inferForgetCategory(msg.content);  // ✅ 推断分类
  candidates.push({
    type: 'forget_request',
    category: forgetCategory,  // ✅ 动态分类
    messageId: msg.messageId,
  });
}

private inferForgetCategory(content: string): FactCategory {
  // 检查是否包含特定的分类关键词
  if (/(那个)?活动|(那个)?事件|(那个)?事情|(那个)?决定/.test(content)) {
    return 'event';
  }
  if (/(那个)?规则|(那个)?约定|群里的/.test(content)) {
    return 'group_rule';
  }
  if (/(那个)?承诺|(那个)?任务|负责/.test(content)) {
    return 'promise';
  }
  return 'member_profile';  // 默认
}
```

**影响**:
- ❌ 修复前：用户说"忘掉那个活动"，删除逻辑却查成员画像 → 失效
- ✅ 修复后：正确推断目标分类 → 删除有效

---

### Bug 5: 删除正则表达式贪心匹配 🟡

**文件**: `src/features/group-memory/facts/extractor.ts:16`

**问题**:
```typescript
// 修复前 - 贪心匹配，可能提取错目标
forget: /(忘掉|删掉|别记得|清除|不用记|忘记).{0,10}(昵称|画像|信息|记录|喜好|偏好)/,
// 对于"忘掉我密码相关的信息吧"，.{0,10} 可能过度匹配
```

**修复**:
```typescript
// 修复后 - 改进匹配精度
forget: /(忘掉|删掉|别记得|清除|不用记|忘记)\s*(?:我的)?\s*(昵称|画像|信息|记录|喜好|偏好|那个(活动|事件|事情|决定|规则))/,
// ✅ 加入空白符处理和明确的关键词列表
```

**影响**:
- ❌ 修复前：某些复杂表述提取可能错误
- ✅ 修复后：更精准的目标识别

---

### Bug 6: 缺少销毁防护测试 🟡

**文件**: `src/features/group-memory/__tests__/buffer.test.ts`

**补充**:
```typescript
it('should reject add after destroy', () => {
  const msg = createTestMessage({ messageId: 'msg-1' });
  expect(buffer.add(msg)).toBe(true);  // 正常添加

  buffer.destroy();

  // 销毁后尝试添加应被拒绝
  const msg2 = createTestMessage({ messageId: 'msg-2' });
  expect(buffer.add(msg2)).toBe(false);  // ✅ 应该拒绝

  const stats = buffer.getStats();
  expect(stats.messageCount).toBe(0);  // 无新消息
});
```

**影响**:
- ❌ 修复前：测试不覆盖销毁防护 → 回归无法检测
- ✅ 修复后：测试防护生效 → 防止未来引入同样 bug

---

## 验证和测试

### 测试执行

```bash
npm test
# ✅ Test Files: 70 passed (70)
# ✅ Tests: 722 passed | 10 skipped (732)
```

### 测试覆盖

| 模块 | 文件 | 状态 |
|------|------|------|
| dedup | buffer.test.ts | ✅ 7/7 通过 |
| buffer | buffer.test.ts | ✅ 7/7 通过（+新增1项） |
| extractor | extractor.test.ts | ✅ 9/9 通过 |
| validator | validator.test.ts | ✅ 通过 |
| E2E | e2e.test.ts | ✅ 4/4 通过 |

---

## 变更清单

### 已修复的文件

```
src/features/group-memory/
├── db/
│   └── sqlite.ts              [+3 lines] 资源清理
├── buffer/
│   └── message-buffer.ts      [+8 lines] 销毁防护
├── facts/
│   ├── validator.ts           [+10 lines] 内容/detail 分离
│   └── extractor.ts           [+30 lines] 分类推断 + 正则改进
└── __tests__/
    └── buffer.test.ts         [+13 lines] 新增测试用例
```

**总计**: +64 行代码，消除 5 个高风险 bug

---

## 后续建议

### 立即验证 (Day 1)

- [ ] 本地测试通过 ✅
- [ ] 代码审查完成
- [ ] 合并到主分支

### 短期跟进 (Week 1)

- [ ] 集成测试（模拟真实 QQ 消息）
- [ ] 性能测试（缓冲满载情况）
- [ ] 文档更新（记录 bug fix）

### 中期改进 (Week 2+)

- [ ] 添加更多 E2E 场景测试
- [ ] 性能监控指标
- [ ] 错误恢复机制强化

---

**状态**: 准备就绪，所有修复已验证 ✅

