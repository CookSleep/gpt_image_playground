import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import { getImageEditAncestorIds, getImageEditTree } from './imageEditTree'

function task(id: string, createdAt: number, outputImages: string[], overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    prompt: '示例',
    params: { ...DEFAULT_PARAMS, n: outputImages.length },
    inputImageIds: [],
    outputImages,
    status: 'done',
    error: null,
    createdAt,
    finishedAt: createdAt + 1,
    elapsed: 1,
    ...overrides,
  }
}

describe('getImageEditTree', () => {
  it('合并批量输出，按创建时间排列分支并保留派生所用的具体图片', () => {
    const original = task('original', 1, ['a'])
    const batch = task('batch', 2, ['b', 'c', 'b'], { inputImageIds: ['a'] })
    const sibling = task('sibling', 3, ['d'], { inputImageIds: ['a'] })
    const edit = task('edit', 4, ['e', 'f'], { inputImageIds: ['c'] })
    const tasks = Object.freeze([edit, sibling, original, batch, task('other', 5, ['g'])])
    const tree = getImageEditTree(tasks, 'edit', 'f')!

    expect(tree.root).toMatchObject({
      id: 'task:original',
      parentId: null,
      parentImageId: null,
      children: [
        { id: 'task:batch', imageIds: ['b', 'c'], parentId: 'task:original', parentImageId: 'a' },
        { id: 'task:sibling', imageIds: ['d'] },
      ],
    })
    expect(tree.currentNode).toBe(tree.root.children[0].children[0])
    expect(tree.currentNode.task).toBe(edit)
    expect(tree.currentNode).toMatchObject({ parentId: 'task:batch', parentImageId: 'c', imageIds: ['e', 'f'] })
    expect(tree).toMatchObject({
      currentImageId: 'f',
      totalNodes: 4,
      branchCount: 2,
      previewThumbImageIds: ['a', 'c', 'f'],
    })
  })

  it('从文生图源图查看后续编辑，同一时间创建的分支保持原顺序', () => {
    const tasks = [
      task('original', 1, ['a', 'b']),
      task('second', 2, ['c'], { inputImageIds: ['b'] }),
      task('first', 2, ['d'], { inputImageIds: ['a'] }),
    ]
    const tree = getImageEditTree(tasks, 'original', 'b')!
    expect(tree.currentNode).toBe(tree.root)
    expect(tree.root.children.map((node) => node.id)).toEqual(['task:second', 'task:first'])
    expect(tree.previewThumbImageIds).toEqual(['a', 'b', 'c'])
    expect(getImageEditTree(tasks, 'original', 'a')?.previewThumbImageIds).toEqual(['a', 'c', 'd'])
  })

  it('单图和批量文生图没有有效编辑时均不展示', () => {
    const tasks = [
      task('single', 1, ['a']),
      task('batch', 2, ['b', 'c']),
      task('running', 3, ['d'], { inputImageIds: ['a'], status: 'running' }),
      task('failed', 4, ['e'], { inputImageIds: ['b'], status: 'error' }),
      task('empty', 5, [], { inputImageIds: ['c'] }),
    ]
    expect(getImageEditTree(tasks, 'single', 'a')).toBeNull()
    expect(getImageEditTree(tasks, 'batch', 'b')).toBeNull()
    expect(getImageEditTree(tasks, 'running', 'd')).toBeNull()
    expect(getImageEditTree(tasks, 'failed', 'e')).toBeNull()
  })

  it('当前任务和输出图必须同时匹配', () => {
    const tasks = [task('original', 1, ['a']), task('edit', 2, ['b'], { inputImageIds: ['a'] })]
    expect(getImageEditTree(tasks, 'missing', 'b')).toBeNull()
    expect(getImageEditTree(tasks, 'edit', 'a')).toBeNull()
  })

  it('优先选择输入中的遮罩目标，参考图按原顺序去重，共享缺少生成记录的源图', () => {
    const tasks = [
      task('ref', 1, ['ref1']),
      task('masked', 2, ['a'], {
        inputImageIds: ['ref1', 'upload', 'ref2', 'ref1', 'upload'],
        maskTargetImageId: 'upload',
      }),
      task('fallback', 3, ['b'], { inputImageIds: ['upload', 'ref2'], maskTargetImageId: 'missing' }),
    ]
    const tree = getImageEditTree(tasks, 'masked', 'a')!
    expect(tree.root.task).toBeUndefined()
    expect(tree.root).toMatchObject({
      id: 'source:upload',
      imageIds: ['upload'],
      referenceImageIds: [],
      parentId: null,
      parentImageId: null,
      children: [
        { id: 'task:masked', parentId: 'source:upload', parentImageId: 'upload', referenceImageIds: ['ref1', 'ref2'] },
        { id: 'task:fallback', parentImageId: 'upload', referenceImageIds: ['ref2'] },
      ],
    })
    expect(tree).toMatchObject({ totalNodes: 3, branchCount: 2, previewThumbImageIds: ['upload', 'a'] })
    expect(getImageEditTree(tasks, 'ref', 'ref1')).toBeNull()
  })

  it('同图任务交错完成时按提交时最近的完成记录归属，完成时间等于提交时间也可用', () => {
    const tasks = [
      task('old', 1, ['a'], { finishedAt: null }),
      task('slow', 2, ['a'], { finishedAt: 8 }),
      task('early', 3, ['b'], { inputImageIds: ['a'] }),
      task('fast', 4, ['a'], { finishedAt: 5 }),
      task('middle', 5, ['c'], { inputImageIds: ['a'] }),
      task('late', 8, ['d'], { inputImageIds: ['a'] }),
    ]
    expect(getImageEditTree(tasks, 'early', 'b')?.root.id).toBe('task:old')
    expect(getImageEditTree(tasks, 'middle', 'c')?.root.id).toBe('task:fast')
    expect(getImageEditTree(tasks, 'late', 'd')?.root.id).toBe('task:slow')
  })

  it('尚未完成或同时创建的同图任务不能取代外部源图', () => {
    const tasks = [
      task('pending', 1, ['a'], { finishedAt: 5 }),
      task('same', 2, ['a'], { finishedAt: 2 }),
      task('edit', 2, ['b'], { inputImageIds: ['a'] }),
    ]
    expect(getImageEditTree(tasks, 'edit', 'b')?.root.id).toBe('source:a')
  })

  it('批量输出中的未变图片保留原分支，其他输出可继续派生', () => {
    const tasks = [
      task('original', 1, ['a']),
      task('batch', 2, ['a', 'b'], { inputImageIds: ['a'] }),
      task('retry', 3, ['c'], { inputImageIds: ['a'] }),
      task('edit', 4, ['d'], { inputImageIds: ['b'] }),
    ]
    const tree = getImageEditTree(tasks, 'batch', 'a')!
    expect(tree.root.children.map((node) => node.id)).toEqual(['task:batch', 'task:retry'])
    expect(tree.currentNode.children[0].id).toBe('task:edit')
    expect(tree.previewThumbImageIds).toEqual(['a', 'd'])
  })

  it('长链预览仅保留源图、直接父图和当前图', () => {
    const tasks = [
      task('first', 1, ['b'], { inputImageIds: ['a'] }),
      task('second', 2, ['c', 'd'], { inputImageIds: ['b'] }),
      task('third', 3, ['e'], { inputImageIds: ['d'] }),
    ]
    const tree = getImageEditTree(tasks, 'third', 'e')!
    expect(tree.branchCount).toBe(1)
    expect(tree.previewThumbImageIds).toEqual(['a', 'd', 'e'])
  })
})

describe('getImageEditAncestorIds', () => {
  it('仅返回从根到目标的完整路径，支持根节点和不存在的目标', () => {
    const tasks = [
      task('first', 1, ['b'], { inputImageIds: ['a'] }),
      task('second', 2, ['c'], { inputImageIds: ['b'] }),
      task('sibling', 3, ['d'], { inputImageIds: ['a'] }),
    ]
    const root = getImageEditTree(tasks, 'sibling', 'd')!.root
    expect([...getImageEditAncestorIds(root, 'task:second')]).toEqual(['source:a', 'task:first', 'task:second'])
    expect(getImageEditAncestorIds(root, root.id)).toEqual(new Set([root.id]))
    expect(getImageEditAncestorIds(root, 'task:missing')).toEqual(new Set())
  })
})
