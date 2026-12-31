import type useServices from '@/database/useServices'
import type { ConnectionBridge } from '../connectionBridge'
import type { PermissionMode } from '../approval'
import type { UserFieldName } from '../connectionFields'

export interface CredentialRequest {
  toolCallId: string
  /** What the user is asked for. Empty when the form only confirms the connection */
  fields: UserFieldName[]
  /** The call sets another broker, which does not get the login details of the old one */
  resetCredentials?: boolean
  /** The call sets another proxy, and "replaced" also dropped the login details of the old one */
  newProxy?: 'added' | 'replaced'
  previousName?: string
  changes?: string
}

/**
 * Dependencies of the MQTT tools.
 *
 * Nothing is imported directly so the tools can be unit tested with fakes.
 */
export interface AgentToolDeps {
  bridge: ConnectionBridge
  services: Pick<
    ReturnType<typeof useServices>,
    | 'connectionService'
    | 'messageService'
    | 'topicNodeService'
    | 'collectionService'
    | 'scriptService'
    | 'dashboardService'
    | 'widgetService'
  >
  store: { getters: any; dispatch: (type: string, payload?: any) => Promise<any> }
  router: {
    push: (location: string) => Promise<any>
    currentRoute: { path: string; query: any; params: any }
  }
  requestCredentials?: (draft: ConnectionModel, changedBroker: boolean, options: CredentialRequest) => Promise<boolean>
  getPermissionMode: () => PermissionMode
  getConversationId: () => string
}
