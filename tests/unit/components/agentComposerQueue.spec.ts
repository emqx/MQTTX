import { expect } from 'chai'
import { createLocalVue, shallowMount } from '@vue/test-utils'
import AgentComposer from '@/components/agent/AgentComposer.vue'
import type { OutgoingMessage } from '@/utils/ai/agent/attachments'

const mountComposer = (queued: OutgoingMessage) => {
  const warnings: string[] = []
  const wrapper = shallowMount(AgentComposer, {
    localVue: createLocalVue(),
    sync: false,
    propsData: { model: 'gpt-4o', queuedMessages: [queued] },
    mocks: {
      $t: (key: string) => key,
      $message: { warning: (message: string) => warnings.push(message) },
    },
  })
  const composer = wrapper.vm as typeof wrapper.vm & {
    snapshotDraft(): OutgoingMessage | null
    restoreDraft(draft: OutgoingMessage | null): void
    addFiles(files: File[]): Promise<void>
  }
  const edit = () => wrapper.find('.queue-act').trigger('click')
  return { wrapper, composer, warnings, edit }
}

describe('Agent composer queue', () => {
  it('edits a queued message with its text, skill, connections and files intact', async () => {
    const file = new Blob(['test'])
    const queued: OutgoingMessage = {
      content: 'check my payload',
      skill: { skill: 'payload' },
      connections: [{ id: 'local', name: 'Local' }],
      attachments: [
        { kind: 'text', name: 'sample.txt', size: file.size, file },
        { kind: 'certificate', name: 'ca.pem', size: 42, path: '/example/ca.pem' },
      ],
    }
    const { wrapper, composer, edit } = mountComposer(queued)
    await edit()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('remove-queued')).to.deep.equal([[0]])
    expect(wrapper.findAll('.attachment')).to.have.length(2)
    const draft = composer.snapshotDraft()!
    expect(draft.content).to.equal(queued.content)
    expect(draft.skill).to.deep.equal(queued.skill)
    expect(draft.connections).to.deep.equal(queued.connections)
    expect(draft.attachments[0].file).to.equal(file)
    expect(draft.attachments[1].path).to.equal('/example/ca.pem')
    wrapper.destroy()
  })

  it('recreates image previews for an attachment-only draft and releases old URLs', async () => {
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    const revoked: string[] = []
    let image = 0
    URL.createObjectURL = () => `blob:preview-${++image}`
    URL.revokeObjectURL = (url) => revoked.push(url)
    const file = new Blob(['image'], { type: 'image/png' })
    const { wrapper, composer, edit } = mountComposer({
      content: '',
      attachments: [{ kind: 'image', name: 'image.png', size: file.size, mediaType: file.type, file }],
    })
    try {
      await edit()
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.attachment-thumb').attributes('src')).to.equal('blob:preview-1')
      const draft = composer.snapshotDraft()!
      expect(draft.attachments[0].file).to.equal(file)
      expect(draft.attachments[0]).not.to.have.property('previewUrl')
      composer.restoreDraft(null)
      expect(composer.snapshotDraft()).to.equal(null)
      composer.restoreDraft(draft)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.attachment-thumb').attributes('src')).to.equal('blob:preview-2')
    } finally {
      wrapper.destroy()
      URL.createObjectURL = originalCreate
      URL.revokeObjectURL = originalRevoke
    }
    expect(revoked).to.deep.equal(['blob:preview-1', 'blob:preview-2'])
  })

  it('leaves the queue and existing draft alone, including whitespace and skill selections', async () => {
    const { wrapper, composer, edit, warnings } = mountComposer({
      content: 'next',
      attachments: [],
      skill: { skill: 'payload' },
    })
    for (const draft of [
      { content: '  draft\n  text  ', attachments: [] },
      { content: '', skill: { skill: 'schema' }, attachments: [] },
    ]) {
      composer.restoreDraft(draft)
      await edit()
      expect(composer.snapshotDraft()).to.deep.include(draft)
      expect(wrapper.emitted('remove-queued')).to.equal(undefined)
    }
    expect(warnings).to.deep.equal(['agent.queue.draftInUse', 'agent.queue.draftInUse'])
    wrapper.destroy()
  })

  it('does not attach dropped files to another conversation while reading them', async () => {
    const { wrapper, composer } = mountComposer({ content: 'next', attachments: [] })
    const file = { name: 'sample.txt', size: 1, slice: () => ({ arrayBuffer: async () => Uint8Array.of(65).buffer }) }
    const reading = composer.addFiles([file as File, file as File])
    composer.restoreDraft(null)
    await reading
    expect(composer.snapshotDraft()).to.equal(null)
    wrapper.destroy()
  })

  it('offers an explicit resume action only while paused and idle', async () => {
    const { wrapper } = mountComposer({ content: 'next', attachments: [] })
    expect(wrapper.find('.queue-resume').exists()).to.equal(false)
    wrapper.setProps({ queuePaused: true, isResponseStreaming: true, disabled: true, value: 'draft' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.queue-resume').attributes('disabled')).to.equal('disabled')
    expect(wrapper.find('[data-test="queue-send"]').attributes('title')).to.equal('agent.queue.pausedAdd')
    wrapper.setProps({ disabled: false, isResponseStreaming: false, compacting: true })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.queue-resume').attributes('disabled')).to.equal('disabled')
    wrapper.setProps({ compacting: false })
    await wrapper.vm.$nextTick()
    await wrapper.find('.queue-resume').trigger('click')
    expect(wrapper.emitted('resume-queue')).to.have.length(1)
    wrapper.destroy()
  })
})
