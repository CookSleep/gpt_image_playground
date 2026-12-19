import type { TaskRecord } from '../types'

export interface ImageEditNode {
  imageId: string
  task?: TaskRecord
  referenceImageIds: string[]
  children: ImageEditNode[]
}

interface LinkedImage extends ImageEditNode {
  parent?: LinkedImage
}

export function getImageEditTree(tasks: readonly TaskRecord[], taskId: string, imageId: string) {
  const completed = tasks.filter((task) => task.status === 'done' && task.outputImages.length > 0)
    .sort((a, b) => a.createdAt - b.createdAt)
  const sources = new Map<string, LinkedImage>()
  const outputs = new Map<string, Array<LinkedImage & { task: TaskRecord }>>()
  let current: LinkedImage | undefined

  for (const task of completed) {
    const inputs = task.inputImageIds ?? []
    const primary = task.maskTargetImageId && inputs.includes(task.maskTargetImageId) ? task.maskTargetImageId : inputs[0]
    const referenceImageIds = [...new Set(inputs.filter((id) => id !== primary))]
    let parent: LinkedImage | undefined

    if (primary) {
      // 图片按内容去重。只用提交编辑前已存在的结果作为上游。
      parent = outputs.get(primary)?.find((output) => output.task.createdAt < task.createdAt
        && (output.task.finishedAt ?? output.task.createdAt) <= task.createdAt) ?? sources.get(primary)
      if (!parent) {
        parent = { imageId: primary, referenceImageIds: [], children: [] }
        sources.set(primary, parent)
      }
    }

    for (const outputId of new Set(task.outputImages)) {
      const node = { imageId: outputId, task, referenceImageIds, children: [], parent }
      parent?.children.push(node)
      if (task.id === taskId && outputId === imageId) current = node

      // 内容未变的编辑仍显示为一个结果，但后续使用原图的编辑仍从原图分支。
      if (outputId === primary) continue
      const matches = outputs.get(outputId)
      if (matches) matches.unshift(node)
      else outputs.set(outputId, [node])
    }
  }

  if (!current?.parent) return null
  let root = current.parent
  while (root.parent) root = root.parent
  return { root, current }
}
