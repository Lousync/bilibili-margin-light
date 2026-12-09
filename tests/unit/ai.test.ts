import { describe, expect, it } from 'vitest';
import { buildAiMessages, compactCandidates, parseAiPlan, type AiCandidate } from '../../src/shared/ai';

const candidate = (bvid: string, title: string): AiCandidate => ({
  bvid, title, author: 'UP', mid: '1', duration: 600, cover: '', source: '历史',
});

const candidates = [candidate('BV1xx411c7mD', '视频 A'), candidate('BV1GJ411x7h7', '视频 B')];

describe('AI 推荐结果解析', () => {
  it('只保留候选里真实存在的 bvid，并去重/限制数量', () => {
    const text = JSON.stringify({
      summary: '测试',
      recommendations: [
        { bvid: 'BV1xx411c7mD', reason: '适合入门' },
        { bvid: 'BV1xx411c7mD', reason: '重复' },
        { bvid: 'BVfake', reason: '编造' },
        { bvid: 'BV1GJ411x7h7', reason: '进阶' },
      ],
      playlists: [
        { name: '入门', description: '从零开始', items: [{ bvid: 'BV1xx411c7mD', reason: 'a' }, { bvid: 'BVfake', reason: 'b' }] },
        { name: '空的', items: [] },
      ],
    });
    const plan = parseAiPlan(text, candidates);
    expect(plan.recommendations.map((item) => item.bvid)).toEqual(['BV1xx411c7mD', 'BV1GJ411x7h7']);
    expect(plan.playlists).toHaveLength(1);
    expect(plan.playlists[0].items).toHaveLength(1);
  });

  it('兼容 ```json 代码块和前后解释', () => {
    const plan = parseAiPlan('说明\n```json\n{"summary":"ok","recommendations":[{"bvid":"BV1xx411c7mD","reason":"r"}]}\n```', candidates);
    expect(plan.summary).toBe('ok');
    expect(plan.recommendations).toHaveLength(1);
  });

  it('非法 JSON 或没有可用视频时抛错', () => {
    expect(() => parseAiPlan('not json', candidates)).toThrow();
    expect(() => parseAiPlan('{"recommendations":[{"bvid":"BVfake","reason":"x"}]}', candidates)).toThrow();
  });

  it('候选摘要会截断标题和总数', () => {
    const many = Array.from({ length: 100 }, (_, i) => candidate(`BV${String(i).padStart(10, '0')}`, 'x'.repeat(200)));
    const compact = compactCandidates(many);
    expect(compact).toHaveLength(80);
    expect(compact[0].title).toHaveLength(100);
  });

  it('提示词包含用户偏好和候选 bvid', () => {
    const messages = buildAiMessages(candidates, '想看算法');
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('只能使用');
    expect(messages[1].content).toContain('想看算法');
    expect(messages[1].content).toContain('BV1xx411c7mD');
  });
});
