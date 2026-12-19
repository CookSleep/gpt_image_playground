import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import { getImageEditTree } from './imageEditTree'

function task(id: string, createdAt: number, inputImageIds: string[], outputImages: string[], overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id, prompt: id, params: DEFAULT_PARAMS, inputImageIds, outputImages,
    status: 'done', error: null, createdAt, finishedAt: createdAt + 1, elapsed: 1, ...overrides,
  }
}

describe('图片编辑树', () => {
  it('从生成原图串联编辑，并保留批量提示词与多图结果产生的分支', () => {
    const tasks = [
      task('批量编辑 B', 40, ['edit'], ['variant-c']),
      task('初次编辑', 20, ['original'], ['edit']),
      task('无关任务', 5, [], ['unrelated']),
      task('原图', 10, [], ['original']),
      task('批量编辑 A', 30, ['edit'], ['variant-a', 'variant-b']),
      task('继续编辑', 50, ['variant-b'], ['final']),
    ]
    const tree = getImageEditTree(tasks, '批量编辑 A', 'variant-b')!
    expect(tree.root.imageId).toBe('original')
    expect(tree.root.children.map((node) => node.imageId)).toEqual(['edit'])
    const branches = tree.root.children[0].children
    expect(branches.map((node) => node.imageId)).toEqual(['variant-a', 'variant-b', 'variant-c'])
    expect(tree.current).toBe(branches[1])
    expect(tree.current.children.map((node) => node.imageId)).toEqual(['final'])
    expect(getImageEditTree(tasks, '原图', 'original')).toBeNull()
  })

  it('使用遮罩目标作为主图并记录其他参考图，缺少生成记录的输入仍可作为根节点', () => {
    const edit = task('遮罩编辑', 20, ['style', 'target', 'style'], ['result'], { maskTargetImageId: 'target' })
    const tree = getImageEditTree([edit], edit.id, 'result')!
    expect(tree.root.imageId).toBe('target')
    expect(tree.root.task).toBeUndefined()
    expect(tree.current.referenceImageIds).toEqual(['style'])
  })

  it('提交时尚未完成的任务和内容未变的编辑不会改变主图来源', () => {
    const unchanged = task('未变', 20, ['source'], ['source'])
    const late = task('较晚完成的同图', 10, ['other'], ['source'], { finishedAt: 50 })
    const edit = task('修改', 30, ['source'], ['result'])
    const tree = getImageEditTree([edit, unchanged, late], edit.id, 'result')!
    expect(tree.root.imageId).toBe('source')
    expect(tree.root.children.map((node) => node.task?.id)).toEqual([unchanged.id, edit.id])
  })
})
