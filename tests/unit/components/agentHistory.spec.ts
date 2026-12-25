import '../mocks/browserStorage'
import { expect } from 'chai'
import fs from 'fs'
import path from 'path'
import { Card, MessageBox, Popover } from 'element-ui'
import { mount, Wrapper } from '@vue/test-utils'
import { Vue } from 'vue-property-decorator'
import { compile, parseComponent } from 'vue-template-compiler'
import AgentHeader from '@/components/agent/AgentHeader.vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import AgentSidebar from '@/components/agent/AgentSidebar.vue'

const { methods } = (AgentPanel as any).options
const DAY = 24 * 60 * 60 * 1000
const conversations = [
  { id: 'a', title: 'Active chat', updateAt: Date.now() },
  { id: 'b', title: '', updateAt: Date.now() },
  { id: 'c', title: 'Old chat', updateAt: Date.now() - 40 * DAY },
]

const mocks = { $t: (key: string) => key }
const settle = async () => {
  for (let i = 0; i < 4; i++) await Vue.nextTick()
}

describe('Agent history', () => {
  // Global like in the app: components of a `localVue` do not reach nested components in every run of the whole suite
  const registry = (Vue as any).options.components
  before(() => Object.assign(registry, { ElCard: Card, ElPopover: Popover }))
  after(() => ['ElCard', 'ElPopover'].forEach((name) => delete registry[name]))

  describe('in the float window', () => {
    let header: Wrapper<Vue>
    let keysAtPanel: string[]

    /** The header under a parent that holds `historyOpen`, like the panel does with `.sync` */
    const mountHeader = async () => {
      keysAtPanel = []
      const Parent = {
        components: { AgentHeader },
        data: () => ({ open: false, mode: 'float', conversations }),
        methods: { onEsc: (event: KeyboardEvent) => keysAtPanel.push(event.key) },
        template: `<div @keydown.esc="onEsc"><agent-header ref="header" :mode="mode" :history-open.sync="open"
        :conversations="conversations" active-id="a" running-id="b" /></div>`,
      }
      const parent = mount(Parent as any, { mocks, attachToDocument: true, sync: false })
      header = parent.find(AgentHeader as any)
      header.find('[data-test="history"]').trigger('click')
      await settle()
      return parent
    }
    const isOpen = () => (header.props() as any).historyOpen
    const hasMenu = () => Boolean(header.element.querySelector('.contextmenu'))
    const press = async (key: string, target: Element) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: 27, bubbles: true } as KeyboardEventInit))
      await settle()
    }
    const openRowMenu = async (row: number) => {
      header.findAll('.conv-actions').at(row).trigger('click')
      await settle()
      expect(hasMenu()).to.equal(true)
    }

    let parent: Wrapper<Vue>
    beforeEach(async () => {
      parent = await mountHeader()
      expect(isOpen()).to.equal(true)
    })
    afterEach(() => {
      parent.destroy()
      document.querySelectorAll('.el-message-box__wrapper').forEach((el) => el.remove())
    })

    it('drops the list when full screen removes the popover before its closing animation ends', async () => {
      expect(header.findAll('.conv').length).to.equal(3)
      Object.assign(parent.vm, { open: false, mode: 'full' })
      await settle()
      Object.assign(parent.vm, { mode: 'float' })
      await settle()
      expect(header.findAll('.conv').length).to.equal(0)
    })

    it('shows the sidebar list: groups by day, times and the running conversation', () => {
      const list = header.find('.el-popover')
      expect(list.findAll('.group-title').wrappers.map((title) => title.text())).to.deep.equal([
        'agent.today',
        'agent.older',
      ])
      expect(list.findAll('.conv-name').wrappers.map((name) => name.text())).to.deep.equal([
        'Active chat',
        'agent.untitled',
        'Old chat',
      ])
      expect(list.findAll('.conv-time').length).to.equal(2)
      expect(list.findAll('.live').length).to.equal(1)
      expect(list.find('.conv.active').text()).to.contain('Active chat')
    })

    it('closes after choosing a conversation, also the active one', async () => {
      header.find('.conv.active').trigger('click')
      await settle()
      expect(header.emitted().select).to.deep.equal([['a']])
      expect(isOpen()).to.equal(false)
    })

    it('closes on a click outside, but not on one in the list', async () => {
      header.find('.group-title').trigger('click')
      await settle()
      expect(isOpen()).to.equal(true)

      document.body.click()
      await settle()
      expect(isOpen()).to.equal(false)
    })

    it('closes the row menu first on Esc, then the list, and never the window', async () => {
      await openRowMenu(0)
      const target = header.find('[data-test="history"]').element

      await press('Escape', target)
      expect([hasMenu(), isOpen()]).to.deep.equal([false, true])
      await press('Escape', target)
      expect(isOpen()).to.equal(false)
      expect(keysAtPanel).to.deep.equal([])

      await press('Escape', target)
      expect(keysAtPanel).to.deep.equal(['Escape'])
    })

    it('closes the row menu on a click elsewhere in the list', async () => {
      await openRowMenu(0)
      header.find('.group-title').trigger('click')
      await settle()
      expect([hasMenu(), isOpen()]).to.deep.equal([false, true])
    })

    it('stays open while a row is deleted or renamed from its menu', async () => {
      await openRowMenu(1)
      header.find('.context-menu__item.danger').trigger('click')
      await settle()
      expect(header.emitted().delete).to.deep.equal([['c']])
      expect([hasMenu(), isOpen()]).to.deep.equal([false, true])

      const dialog = document.createElement('div')
      dialog.className = 'el-message-box__wrapper'
      dialog.innerHTML = '<button></button>'
      document.body.appendChild(dialog)
      const button = dialog.querySelector('button') as HTMLElement
      button.click()
      await press('Escape', button)
      expect(isOpen()).to.equal(true)
    })

    it('takes no focus on a mouse click, which would show the focus ring with the next key', () => {
      for (const selector of ['[data-test="history"]', '.conv']) {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        header.find(selector).element.dispatchEvent(event)
        expect(event.defaultPrevented, selector).to.equal(true)
      }
    })

    it('does not drag the window from the list', () => {
      const panel: any = { ...methods, mode: 'float', floatRect: {}, dragging: false }
      const press = (selector: string) => {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        header.element.addEventListener('mousedown', (e) => methods.startFloatDrag.call(panel, e), { once: true })
        header.find(selector).element.dispatchEvent(event)
        return panel.dragging
      }
      expect(press('.group-title')).to.equal(false)
      expect(press('.title')).to.equal(true)
      panel.stopDragging()
    })
  })

  describe('wiring', () => {
    it('should emit only event names the panel listens for', () => {
      const template = (file: string) =>
        parseComponent(fs.readFileSync(path.resolve(process.cwd(), `src/components/agent/${file}.vue`), 'utf8'))
          .template!.content
      const find = (node: any): any =>
        node?.tag === 'agent-header' ? node : (node?.children ?? []).map(find).find(Boolean)
      const heard = Object.keys(find(compile(template('AgentPanel')).ast).events)
      const emitted = [...template('AgentHeader').matchAll(/\$emit\('([\w-]+)'/g)].map((match) => match[1])

      expect(heard).to.include.members([...emitted, 'select', 'update:historyOpen'])
    })

    it('should pass every list event on from the full screen sidebar', async () => {
      const sidebar = mount(AgentSidebar as any, { mocks, propsData: { conversations }, sync: false })
      sidebar.find('.conv').trigger('click')
      for (const item of [0, 1]) {
        sidebar.findAll('.conv-actions').at(0).trigger('click')
        await settle()
        sidebar.findAll('.context-menu__item').at(item).trigger('click')
        await settle()
      }
      expect(sidebar.emitted()).to.deep.include({ select: [['a']], rename: [['a']], delete: [['a']] })
      sidebar.destroy()
    })

    it('should close only the row menu on Esc in the full screen sidebar', async () => {
      const sidebar = mount(AgentSidebar as any, {
        mocks,
        propsData: { conversations },
        attachToDocument: true,
        sync: false,
      })
      const heard: string[] = []
      const onKeydown = (event: KeyboardEvent) => heard.push(event.key)
      document.addEventListener('keydown', onKeydown)
      const pressEsc = async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await settle()
      }
      sidebar.find('.conv-actions').trigger('click')
      await settle()
      expect(sidebar.find('.contextmenu').exists()).to.equal(true)

      await pressEsc()
      expect(sidebar.find('.contextmenu').exists()).to.equal(false)
      expect(heard).to.deep.equal([])
      await pressEsc()
      expect(heard).to.deep.equal(['Escape'])

      document.removeEventListener('keydown', onKeydown)
      sidebar.destroy()
    })

    it('should ask for the new title and save it', async () => {
      // Without this line in the app, the missing method would look like a cancelled dialog
      const installed = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/element.ts'), 'utf8')
      expect(installed).to.match(/^ *Vue\.prototype\.\$prompt = MessageBox\.prompt$/m)

      const saved: string[][] = []
      const panel = {
        $prompt: MessageBox.prompt,
        ...methods,
        ...mocks,
        conversations,
        applyRename: async (...args: string[]) => saved.push(args),
      }
      const renamed = methods.renameConversation.call(panel, 'a')
      await settle()

      const input = document.querySelector('.el-message-box__input input') as HTMLInputElement | null
      expect(input?.value).to.equal('Active chat')
      input!.value = 'New title'
      input!.dispatchEvent(new Event('input'))
      await settle()
      ;(document.querySelector('.el-message-box__btns .el-button--primary') as HTMLElement).click()
      await renamed
      MessageBox.close()

      expect(saved).to.deep.equal([['a', 'New title']])
    })
  })
})
