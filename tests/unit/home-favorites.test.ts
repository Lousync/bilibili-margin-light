import { describe, expect, it } from 'vitest';
import { buildFavSections } from '../../src/content/api/home-favorites';
import type { Folder } from '../../src/content/api/fav';
import type { Video } from '../../src/content/api/feed';

const folder = (id: string, title: string, count: number, isPrivate = false): Folder => ({
  id, title, count, cover: `cover-${id}`, mid: '1', isDefault: false, isPrivate,
});

const video = (bvid: string, pubdate: number): Video => ({
  bvid, cid: 0, title: bvid, cover: '', duration: 60,
  author: 'UP', mid: '1', face: '', views: 1, danmaku: 1, pubdate,
});

describe('首页收藏夹聚合', () => {
  const folders = [folder('1', '算法学习', 56), folder('2', '音乐', 16, true), folder('3', '电影', 13)];

  it('按用户选择顺序生成区块，保留总数、封面和私密标记', () => {
    const sections = buildFavSections(['2', '1'], folders, new Map([
      ['1', [video('a', 100), video('b', 200)]],
      ['2', [video('c', 300)]],
    ]));
    expect(sections.map((section) => section.id)).toEqual(['2', '1']);
    expect(sections[0]).toMatchObject({ name: '音乐', count: 16, private: true, cover: 'cover-2' });
    expect(sections[0].videos.map((item) => item.bvid)).toEqual(['c']);
    expect(sections[1]).toMatchObject({ name: '算法学习', count: 56, private: false });
  });

  it('跳过不存在或已删除的收藏夹，空选择返回空数组', () => {
    expect(buildFavSections(['999', '1'], folders, new Map())).toHaveLength(1);
    expect(buildFavSections([], folders, new Map())).toEqual([]);
  });

  it('空收藏夹仍保留区块，视频数组为空', () => {
    const sections = buildFavSections(['3'], folders, new Map());
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ name: '电影', count: 13, videos: [] });
  });
});
