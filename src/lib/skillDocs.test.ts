import { describe, expect, it } from 'vitest'
import CUSTOM_PROVIDER from '../../src-tauri/resources/skills/gpt-image-playground/references/custom-provider.md?raw'
import CUSTOM_PROVIDER_EN from '../../src-tauri/resources/skills/en/gpt-image-playground/references/custom-provider.md?raw'
import PROMPT_DOC from '../../docs/custom-provider-llm-prompt.md?raw'
import PROMPT_DOC_EN from '../../docs/custom-provider-llm-prompt.en.md?raw'
import {
  CUSTOM_PROVIDER_EXAMPLES,
  CUSTOM_PROVIDER_EXAMPLES_EN,
  CUSTOM_PROVIDER_LLM_PROMPT,
  CUSTOM_PROVIDER_LLM_PROMPT_EN,
  CUSTOM_PROVIDER_MANIFEST_SPEC,
  CUSTOM_PROVIDER_MANIFEST_SPEC_EN,
} from './settingsCustomProvider'

function extractPromptBlock(doc: string) {
  return doc.slice(doc.indexOf('````text\n') + 9, doc.lastIndexOf('\n````'))
}

describe('随附 Skill', () => {
  it('自定义服务商说明与应用的提示词一致', () => {
    expect(CUSTOM_PROVIDER).toContain(CUSTOM_PROVIDER_MANIFEST_SPEC)
    expect(CUSTOM_PROVIDER).toContain(CUSTOM_PROVIDER_EXAMPLES)
  })

  it('英文版自定义服务商说明与英文提示词一致', () => {
    expect(CUSTOM_PROVIDER_EN).toContain(CUSTOM_PROVIDER_MANIFEST_SPEC_EN)
    expect(CUSTOM_PROVIDER_EN).toContain(CUSTOM_PROVIDER_EXAMPLES_EN)
  })
})

describe('自定义服务商提示词文档', () => {
  it('与“复制给 LLM”的提示词一致', () => {
    expect(extractPromptBlock(PROMPT_DOC)).toBe(CUSTOM_PROVIDER_LLM_PROMPT)
  })

  it('英文版文档与英文提示词一致', () => {
    expect(extractPromptBlock(PROMPT_DOC_EN)).toBe(CUSTOM_PROVIDER_LLM_PROMPT_EN)
  })
})
