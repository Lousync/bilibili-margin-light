import { describe, expect, it } from 'vitest';
import {
  buildTopicSections, parseTopicInput, topicSourceUrl, type HistoryEntry, type LoadedSource,
} from '../../src/content/api/topics';
import type { HomeTopic, HomeTopicSource } from '../../src/shared/settings';
import type { Video } from '../../src/content/api/feed';

const video = (bvid: string, duration = 600): Video => ({
  bvid, cid: 0, title: bvid, cover: '', duration,
  author: 'UP', mid: '1', face: '', views: 1, danmaku: 1, pubdate: 0,
});

const source = (id: string, kind: HomeTopicSource['kind'] = 'season', total = 3): HomeTopicSource => ({
  id, kind, mid: '123', sid: kind === 'video' ? 'BV1xx411c7mD' : '456',
  name: id, cover: '', total,
});

const loaded = (name: string, videos: Video[], extra: Partial<LoadedSource> = {}): LoadedSource => ({
  source: source(name), videos, total: videos.length, error: '', partial: false, ...extra,
});

describe('主题输入解析', () => {
  it('接受 BV 号、视频链接、合集和系列链接', () => {
    expect(parseTopicInput('BV1xx411c7mD')).toEqual({ type: 'video', bvid: 'BV1xx411c7mD' });
    expect(parseTopicInput('https://www.bilibili.com/video/BV1GJ411x7h7?p=2'))
      .toEqual({ type: 'video', bvid: 'BV1GJ411x7h7' });
    expect(parseTopicInput('https://space.bilibili.com/123/lists/456?type=season'))
      .toEqual({ type: 'collection', mid: '123', sid: '456', kind: 'season' });
    expect(parseTopicInput('https://space.bilibili.com/123/lists/456?type=series'))
      .toEqual({ type: 'collection', mid: '123', sid: '456', kind: 'series' });
    expect(parseTopicInput('https://space.bilibili.com/123/lists/456'))
      .toEqual({ type: 'collection', mid: '123', sid: '456', kind: null });
    expect(parseTopicInput('https://space.bilibili.com/123/channel/collectiondetail?sid=456'))
      .toEqual({ type: 'collection', mid: '123', sid: '456', kind: 'season' });
    expect(parseTopicInput('https://space.bilibili.com/123/channel/seriesdetail?sid=456'))
      .toEqual({ type: 'collection', mid: '123', sid: '456', kind: 'series' });
    expect(parseTopicInput('【零到全栈】 https://www.bilibili.com/video/BV16jREBdEX5?p=1 复制链接'))
      .toEqual({ type: 'video', bvid: 'BV16jREBdEX5' });
    expect(parseTopicInput('看这个 BV1xx411c7mD')).toEqual({ type: 'video', bvid: 'BV1xx411c7mD' });
  });

  it('拒绝非 B 站链接和非法 ID', () => {
    expect(parseTopicInput('')).toBeNull();
    expect(parseTopicInput('not a link')).toBeNull();
    expect(parseTopicInput('https://example.com/video/BV1xx411c7mD')).toBeNull();
    expect(parseTopicInput('https://space.bilibili.com/123/lists/0?type=season')).toBeNull();
    expect(parseTopicInput('BV123')).toBeNull();
  });

  it('生成来源链接', () => {
    expect(topicSourceUrl({ kind: 'season', mid: '123', sid: '456' }))
      .toBe('https://space.bilibili.com/123/lists/456?type=season');
    expect(topicSourceUrl({ kind: 'series', mid: '123', sid: '456' }))
      .toBe('https://space.bilibili.com/123/lists/456?type=series');
    expect(topicSourceUrl({ kind: 'video', mid: '1', sid: 'BV1xx411c7mD' }))
      .toBe('https://www.bilibili.com/video/BV1xx411c7mD');
  });
});

describe('主题进度聚合', () => {
  const topic: HomeTopic = {
    id: 't1', name: '考研数学',
    sources: [source('高数基础'), source('线代强化', 'series', 2)],
  };

  it('按来源顺序标记已看/部分观看，并继续第一集未看完的', () => {
    const math = [video('BV1xx411c7mD'), video('BV1GJ411x7h7'), video('BV1Q541167Qg', 300)];
    const linear = [video('BV1Ks411p7fN'), video('BV1Zt411k7Yx')];
    const history = new Map<string, HistoryEntry>([
      ['BV1xx411c7mD', { progress: 600, duration: 600, viewAt: 1 }],
      ['BV1GJ411x7h7', { progress: 120, duration: 600, viewAt: 2 }],
      ['BV1Zt411k7Yx', { progress: 600, duration: 600, viewAt: 3 }],
    ]);
    const sections = buildTopicSections(
      [topic],
      new Map([['t1', [
        loaded('高数基础', math, { total: 3 }),
        loaded('线代强化', linear, { source: source('线代强化', 'series', 2), total: 2 }),
      ]]]),
      history,
      true,
    );
    expect(sections).toHaveLength(1);
    const section = sections[0];
    expect(section).toMatchObject({ total: 5, watched: 2, continueState: 'continue' });
    expect(section.continueTitle).toBe('BV1GJ411x7h7');
    expect(section.continueUrl).toBe('https://www.bilibili.com/video/BV1GJ411x7h7');
    expect(section.continueLabel).toBe('高数基础 · 第 2 集');
    expect(section.sources[0]).toMatchObject({ watched: 1, partial: false });
    expect(section.sources[1]).toMatchObject({ watched: 1, partial: false });
    expect(section.sources[0].videos.map((item) => item.state)).toEqual(['watched', 'partial', 'none']);
  });

  it('没有历史时从第一集开始，不误标已看', () => {
    const sections = buildTopicSections(
      [topic],
      new Map([['t1', [loaded('高数基础', [video('BV1xx411c7mD'), video('BV1GJ411x7h7')])]]]),
      new Map(),
      false,
    );
    expect(sections[0]).toMatchObject({ watched: 0, continueState: 'start', continueTitle: 'BV1xx411c7mD' });
    expect(sections[0].sources[0].videos.every((item) => item.state === 'none')).toBe(true);
  });

  it('历史读取成功但这个主题还没看过时仍显示开始学习', () => {
    const sections = buildTopicSections(
      [topic],
      new Map([['t1', [loaded('高数基础', [video('BV1xx411c7mD'), video('BV1GJ411x7h7')])]]]),
      new Map([['BV1other', { progress: 60, duration: 600, viewAt: 1 }]]),
      true,
    );
    expect(sections[0]).toMatchObject({ watched: 0, continueState: 'start', continueTitle: 'BV1xx411c7mD' });
  });

  it('全部看完时提供重新学习', () => {
    const videos = [video('BV1xx411c7mD'), video('BV1GJ411x7h7')];
    const history = new Map<string, HistoryEntry>(videos.map((item, index) => [
      item.bvid, { progress: 600, duration: 600, viewAt: index + 1 },
    ]));
    const sections = buildTopicSections(
      [topic],
      new Map([['t1', [loaded('高数基础', videos)]]]),
      history,
      true,
    );
    expect(sections[0]).toMatchObject({ watched: 2, continueState: 'restart', continueTitle: 'BV1xx411c7mD' });
  });

  it('来源加载失败时保留主题并给出打开来源入口', () => {
    const sections = buildTopicSections(
      [topic],
      new Map([['t1', [loaded('高数基础', [], { error: '网络错误', partial: true })]]]),
      new Map(),
      false,
    );
    expect(sections[0]).toMatchObject({ total: 0, continueState: 'open', partial: true });
    expect(sections[0].sources[0].error).toBe('网络错误');
    expect(sections[0].continueUrl).toBe('https://space.bilibili.com/123/lists/456?type=season');
  });

  it('没有来源结果的主题不显示', () => {
    expect(buildTopicSections([topic], new Map(), new Map(), false)).toEqual([]);
  });
});
