import '../mocks/browserStorage'
import { expect } from 'chai'
import { Container } from 'typedi'
import Connections from '@/views/connections/index.vue'

const methods = (Connections as any).options.methods

describe('initial connection list load', () => {
  it('shares the child list load and finds connections inside nested collections', async () => {
    const originalGet = Container.get
    let listLoads = 0
    let countQueries = 0
    let details = 0
    const tree = [{ isCollection: true, children: [{ id: 'a', isCollection: false }] }]
    const list = {
      initialLoad: null as Promise<typeof tree> | null,
      loadData: async () => {
        listLoads++
        return tree
      },
    }
    list.initialLoad = list.loadData()
    ;(Container as any).get = () => ({
      getAll: async () => {
        countQueries++
        return []
      },
    })
    const context: any = {
      $refs: { connectionList: list },
      connectionId: 'a',
      oper: undefined,
      refreshConnectionList: methods.refreshConnectionList,
      loadDetail: async () => {
        details++
      },
    }
    try {
      await methods.loadData.call(context, false, true)
      expect(listLoads).to.equal(1)
      expect(countQueries).to.equal(0)
      expect(details).to.equal(1)
      expect(context.isEmpty).to.equal(false)
      expect(context.isLoadingData).to.equal(false)
      await methods.loadData.call(context)
      expect(listLoads).to.equal(2)
      await methods.loadData.call(context, false, true)
      expect(listLoads).to.equal(3)
    } finally {
      Container.get = originalGet
    }
  })
})

describe('loading the opened connection', () => {
  it('ignores a connection that finishes loading after another one was opened', async () => {
    const originalGet = Container.get
    const loads: Record<string, () => void> = {}
    ;(Container as any).get = () => ({
      get: (id: string) => new Promise((resolve) => (loads[id] = () => resolve({ id }))),
    })
    const context: any = { connectionId: 'a', setCurrentConnectionId: () => undefined }
    try {
      const refresh = methods.loadDetail.call(context, 'a')
      context.connectionId = 'b'
      const opened = methods.loadDetail.call(context, 'b')
      loads.b()
      await opened
      loads.a()
      await refresh
      expect(context.currentConnection).to.deep.equal({ id: 'b' })
    } finally {
      Container.get = originalGet
    }
  })
})
