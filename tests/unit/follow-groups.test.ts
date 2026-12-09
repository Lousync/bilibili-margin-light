import { describe, expect, it } from 'vitest';
import { buildSections, type FollowedUp } from '../../src/content/api/follow-groups';
import type { Video } from '../../src/content/api/feed';

const up = (mid: string): FollowedUp => ({ mid, name: `UP ${mid}`, face: '' });

const video = (bvid: string, mid: string, pubdate: number): Video => ({
  bvid, cid: 0, title: bvid, cover: '', duration: 60,
  author: `UP ${mid}`, mid, face: '', views: 1, danmaku: 1, pubdate,
});

describe('首页分组聚合', () => {
  const followings = [up('1'), up('2'), up('3'), up('4')];
  const byMid = new Map<string, Video[]>([
    ['1', [video('v1a', '1', 100), video('v1b', '1', 300)]],
    ['2', [video('v2', '2', 200)]],
    ['3', [video('v3', '3', 400)]],
    ['4', [video('v4', '4', 500)]],
  ]);

  it('按分组聚合、按发布时间倒序，并把未归组的 UP 单独成区', () => {
    const sections = buildSections(
      [{ id: 'g1', name: '英语', mids: ['1', '2'] }, { id: 'g2', name: '编程', mids: ['2', '3'] }],
      followings, byMid, { size: 4, includeUngrouped: true },
    );
    expect(sections.map((section) => section.id)).toEqual(['g1', 'g2', 'ungrouped']);
    expect(sections[0].videos.map((item) => item.bvid)).toEqual(['v1b', 'v2', 'v1a']);
    expect(sections[1].videos.map((item) => item.bvid)).toEqual(['v3', 'v2']);
    expect(sections[2].videos.map((item) => item.bvid)).toEqual(['v4']);
    expect(sections[2].count).toBe(1);
  });

  it('关闭未分组后不生成未分组区块', () => {
    const sections = buildSections(
      [{ id: 'g1', name: '英语', mids: ['1'] }],
      followings, byMid, { size: 4, includeUngrouped: false },
    );
    expect(sections.map((section) => section.id)).toEqual(['g1']);
  });

  it('没有配置分组时回退成全部关注', () => {
    const sections = buildSections([], followings, byMid, { size: 4, includeUngrouped: true });
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ id: 'all', name: '全部关注', count: 4 });
    expect(sections[0].videos.map((item) => item.bvid)).toEqual(['v4', 'v3', 'v1b', 'v2', 'v1a']);
  });

  it('忽略不在关注列表里的 mid，空分组不生成区块', () => {
    const sections = buildSections(
      [{ id: 'empty', name: '空组', mids: ['999'] }, { id: 'g1', name: '英语', mids: ['1'] }],
      followings, byMid, { size: 4, includeUngrouped: false },
    );
    expect(sections.map((section) => section.id)).toEqual(['g1']);
  });

  it('分组全都没有有效 UP 时回退成全部关注', () => {
    const sections = buildSections(
      [{ id: 'empty', name: '空组', mids: ['999'] }],
      followings, byMid, { size: 4, includeUngrouped: false },
    );
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ id: 'all', name: '全部关注', count: 4 });
  });

  it('每个分组最多返回 size × 3 条视频，供首页展开使用', () => {
    const many = Array.from({ length: 40 }, (_, index) => video(`v${index}`, '1', index));
    const sections = buildSections(
      [{ id: 'g1', name: '英语', mids: ['1'] }],
      followings, new Map([['1', many]]), { size: 4, includeUngrouped: false },
    );
    expect(sections[0].videos).toHaveLength(24);
    expect(sections[0].videos[0].bvid).toBe('v39');
  });
});
