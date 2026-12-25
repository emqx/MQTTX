export default {
  topicFilter: {
    zh: '主题筛选',
    en: 'Topic filter',
    tr: 'Konu filtresi',
    ja: 'トピックフィルター',
    hu: 'Témaszűrő',
    ko: '토픽 필터',
  },
  clearTopicFilter: {
    zh: '清除主题筛选',
    en: 'Clear topic filter',
    tr: 'Konu filtresini temizle',
    ja: 'トピックフィルターを解除',
    hu: 'Témaszűrő törlése',
    ko: '토픽 필터 지우기',
  },
  connections: {
    zh: '连接',
    en: 'Connections',
    ja: '接続',
  },
  newConnections: {
    zh: '新建连接',
    en: 'New Connection',
    ja: '新規接続',
  },
  emptyTitle: {
    zh: '开始使用 MQTTX',
    en: 'Get started with MQTTX',
    ja: 'MQTTX を始めましょう',
  },
  emptyDesc: {
    zh: '选择一种方式创建连接。',
    en: 'Choose how to create your first connection.',
    ja: '最初の接続の作成方法を選択してください。',
  },
  emptyNewDesc: {
    zh: '自定义 Broker 配置',
    en: 'Configure your own broker',
    ja: 'ブローカーを自分で設定',
  },
  emptyPublicTitle: {
    zh: '连接公共 Broker',
    en: 'Try public broker',
    ja: 'パブリックブローカーを試す',
  },
  emptyImportDesc: {
    zh: 'JSON、YAML、CSV 等',
    en: 'JSON, YAML, CSV, and more',
    ja: 'JSON、YAML、CSV など',
  },
  emptyBroker: {
    zh: '需要生产级 MQTT 平台？试试 {emqx} 或 {cloud}',
    en: 'Need a production-grade MQTT platform? Try {emqx} or {cloud}',
    ja: '本番環境向けの MQTT プラットフォームが必要ですか？{emqx} または {cloud} をお試しください',
  },
  emqxEnterprise: {
    zh: 'EMQX 企业版',
    en: 'EMQX Enterprise',
    ja: 'EMQX Enterprise',
  },
  hideConnections: {
    zh: '隐藏连接列表',
    en: 'Hide Connections',
    ja: '接続リストを非表示',
  },
  showConnections: {
    zh: '显示连接列表',
    en: 'Show Connections',
    ja: '接続リストを表示',
  },
  search: {
    zh: '搜索',
    en: 'Search',
    ja: '検索',
  },
  searchByTopic: {
    zh: '按主题搜索',
    en: 'Search by Topic',
    ja: 'トピックで検索',
  },
  topicCopied: {
    zh: '复制成功!',
    en: 'Topic copied!',
    ja: 'コピーが成功しました',
  },
  clearHistory: {
    zh: '清除历史记录',
    en: 'Clear Histroy',
    ja: '履歴データの削除',
  },
  notConnect: {
    zh: '客户端未连接',
    en: 'Client not connected',
    ja: 'クライアント未接続',
  },
  persistentSessionUnsubscribe: {
    zh: '持久会话下 Broker 仍保留该订阅，请连接后再取消订阅',
    en: 'The broker keeps this subscription in a persistent session. Connect to unsubscribe',
    ja: '永続セッションではブローカーがこのサブスクリプションを保持します。接続してから購読を解除してください',
  },
  disconnect: {
    zh: '断开连接',
    en: 'Disconnect',
    ja: '接続を切る',
  },
  disconnected: {
    zh: '已断开连接',
    en: 'Disconnected',
    ja: '接続切れ',
  },
  deleteConnect: {
    zh: '删除连接',
    en: 'Delete Connection',
    ja: '接続削除',
  },
  all: {
    zh: '全部',
    en: 'All',
    ja: '全て',
  },
  received: {
    zh: '已接收',
    en: 'Received',
    ja: '受信済み',
  },
  published: {
    zh: '已发送',
    en: 'Published',
    ja: '送信済み',
  },
  writeMsg: {
    zh: '请输入消息',
    en: 'Write a message',
    ja: 'メッセージを入力してください',
  },
  subscriptions: {
    zh: '订阅列表',
    en: 'Subscriptions',
    ja: 'サブスクリプションリスト',
  },
  subscription: {
    zh: '订阅',
    en: 'subscription',
    ja: 'サブスクリプション',
  },
  newSubscription: {
    zh: '添加订阅',
    en: 'New Subscription',
    ja: 'サブスクリプション追加',
  },
  editSubscription: {
    zh: '编辑订阅',
    en: 'Edit Subscription',
    ja: 'サブスクリプションの編集',
  },
  subFailed: {
    zh: '无法订阅 {0}, Error: {1} (Code: {2})',
    en: 'Failed to Subscribe {0}, Error: {1}(Code: {2})',
    ja: 'サブスクリプション失敗：{0}, エラー：{1} (コード：{2})',
  },
  aclSubFailed: {
    zh: '请确保权限正确，并检查 MQTT Broker 的 ACL 配置',
    en: 'Make sure the permissions are correct, and check MQTT broker ACL configuration',
    ja: '権限が正しいことを確認し、MQTTブローカーのACL設定を確認してください',
  },
  connected: {
    zh: '已连接',
    en: 'Connected',
    ja: '接続済み',
  },
  connectFailed: {
    zh: '连接失败',
    en: 'Connect Failed',
    ja: '接続に失敗しました',
  },
  reconnect: {
    zh: '正在重连',
    en: 'Reconnecting',
    ja: '再接続中',
  },
  connectBtn: {
    zh: '连 接',
    en: 'Connect',
    ja: '接 続',
  },
  disconnectedBtn: {
    zh: '断开连接',
    en: 'Disconnect',
    ja: '接続を切る',
  },
  connectionExists: {
    zh: '连接数据已存在',
    en: 'Connection already exists',
    ja: '接続がすでに存在しました',
  },
  brokerIP: {
    zh: '服务器地址',
    en: 'Host',
    ja: 'ホスト',
  },
  brokerPort: {
    zh: '端口',
    en: 'Port',
    ja: 'ポート',
  },
  certType: {
    zh: '证书类型',
    en: 'Certificate',
    ja: '証明書タイプ',
  },
  name: {
    zh: '名称',
    en: 'Name',
    ja: '名前',
  },
  username: {
    zh: '用户名',
    en: 'Username',
    ja: 'ユーザー名',
  },
  password: {
    zh: '密码',
    en: 'Password',
    ja: 'パスワード',
  },
  ca: {
    zh: 'CA 文件',
    en: 'CA File',
    ja: 'CA ファイル',
  },
  cert: {
    zh: '客户端证书',
    en: 'Client Certificate File',
    ja: 'クライアント証明書',
  },
  key: {
    zh: '客户端 key 文件',
    en: 'Client key file',
    ja: 'クライアント キー ファイル',
  },
  connectionTimeout: {
    zh: '连接超时时长',
    en: 'Connect Timeout',
    ja: '接続タイムアウト',
  },
  cleanSession: {
    zh: '清除会话',
    en: 'Clean Session',
    ja: 'セッションクリア',
  },
  autoReconnect: {
    zh: '自动重连',
    en: 'Auto Reconnect',
    ja: '自動再接続',
  },
  reconnectPeriod: {
    zh: '重连周期',
    en: 'Reconnect Period',
    ja: '再接続期間',
  },
  mqttVersion: {
    zh: 'MQTT 版本',
    en: 'MQTT Version',
    ja: 'MQTT バージョン',
  },
  sessionExpiryInterval: {
    zh: '会话过期时间',
    en: 'Session Expiry Interval',
    ja: 'セッション有効期限',
  },
  receiveMaximum: {
    zh: '接收最大数值',
    en: 'Receive Maximum',
    ja: '最大受信数',
  },
  topicAliasMaximum: {
    zh: '主题别名最大值',
    en: 'Topic Alias Maximum',
    ja: 'トピックエイリアスの最大値',
  },
  topicAlias: {
    zh: '主题别名',
    en: 'Topic Alias',
    ja: 'トピックエイリアス',
  },
  maximumPacketSize: {
    zh: '最大数据包大小',
    en: 'Maximum Packet Size',
    ja: '最大パケット サイズ',
  },
  requestResponseInformation: {
    zh: '请求响应信息',
    en: 'Request Response Info',
    ja: 'レスポンス情報をリクエストする',
  },
  requestProblemInformation: {
    zh: '请求失败信息',
    en: 'Request Problem Info',
    ja: '失敗情報をリクエストする',
  },
  userProperties: {
    zh: '用户属性',
    en: 'User Properties',
    ja: 'ユーザー プロパティ',
  },
  topicRequired: {
    zh: '请输入 Topic',
    en: 'Topic is required',
    ja: 'トピックを入力してください',
  },
  topicCannotContain: {
    zh: '不能向包含通配符 #、+ 的 Topic 发布消息',
    en: 'You cannot publish the message to a Topic that contains wildcards characters #, +',
    ja: 'ワイルドカード文字 #、+ を含むトピックにメッセージを送信できません',
  },
  topicWhitespaceHint: {
    zh: '空格检测提示',
    en: 'Whitespace check',
    ja: '空白検出',
  },
  topicTips: {
    zh: '可订阅单个或多个主题，订阅多主题时，请使用逗号分隔（,）',
    en: 'You can subscribe to single or multiple topics, please use comma separation to subscribe to multiple topics (,)',
    ja: '複数のトピックを購読する場合は、カンマで区切ってください（,）。',
  },
  payloadReuired: {
    zh: '请输入 Payload',
    en: 'Payload is required',
    ja: 'Payloadを入力してください',
  },
  color: {
    zh: '标记',
    en: 'Color',
    ja: 'マーク',
  },
  willMessage: {
    zh: '遗嘱消息',
    en: 'Last Will and Testament',
    ja: '遺言',
  },
  strictValidateCertificate: {
    zh: 'SSL 安全',
    en: 'SSL Secure',
    ja: 'SSL証明書',
  },
  willTopic: {
    zh: '遗嘱消息主题',
    en: 'Last-Will Topic',
    ja: '遺言トピック',
  },
  willPayload: {
    zh: '遗嘱消息',
    en: 'Last-Will Payload',
    ja: '遺言 Payload',
  },
  willQos: {
    zh: '遗嘱消息 QoS',
    en: 'Last-Will QoS',
    ja: '遺言 QoS',
  },
  willRetain: {
    zh: '遗嘱消息保留标志',
    en: 'Last-Will Retain',
    ja: '遺言 Retain',
  },
  willDelayInterval: {
    zh: '遗嘱消息延迟时间',
    en: 'Will Delay Interval',
    ja: '遺言ディレイ間隔',
  },
  messageExpiryInterval: {
    zh: '遗嘱消息过期时间',
    en: 'Message Expiry Interval',
    ja: '遺言有効期限',
  },
  contentType: {
    zh: '遗嘱消息描述',
    en: 'Content Type',
    ja: '遺言詳細情報',
  },
  duplicateName: {
    zh: '该名称已存在，请重新命名！',
    en: 'Duplicate name. Please rename it!',
    ja: '名称が既に存在したので、リネームをお願いします！',
  },
  nameTip: {
    zh: '可快速选择已创建过的连接配置',
    en: 'Quick selection of created connection configurations',
    ja: '作成された接続構成を早めに選択することができます',
  },
  clientIdWithTimeTip: {
    zh: '在连接时附加时间戳到 ClientID，以防止重复的连接',
    en: 'Append a timestamp to the ClientID at connection time to prevent duplicate connections',
    ja: '重複接続を防ぐために、ClientIDにタイムスタンプを追加します',
  },
  secureTip: {
    zh: '是否验证服务端证书链和地址名称',
    en: "Whether a client verifies the server's certificate chain and host name",
    ja: "Whether a client verifies the server's certificate chain and host name",
  },
  publishMsg: {
    zh: '发送消息',
    en: 'Publish message',
    ja: 'メッセージを送る',
  },
  gzipLimitExceeded: {
    zh: 'GZIP 解压后的消息超过 {limit} MiB，已跳过该消息。',
    en: 'Skipped a GZIP message because its decompressed size exceeded {limit} MiB.',
    ja: 'GZIP 解凍後のサイズが {limit} MiB を超えたため、メッセージをスキップしました。',
    tr: 'Açılan GZIP mesajı {limit} MiB sınırını aştığı için atlandı.',
    hu: 'A kitömörített GZIP-üzenet mérete meghaladta a(z) {limit} MiB-os korlátot, így kimaradt.',
    ko: 'GZIP 압축 해제 후 크기가 {limit} MiB를 초과하여 메시지를 건너뛰었습니다.',
  },
  receivedMsg: {
    zh: '接收消息',
    en: 'Received message',
    ja: 'メッセージを受信する',
  },
  receivedPayloadDecodedBy: {
    zh: '使用以下格式编码接收到的 Payload',
    en: 'Format Received Payload by',
    ja: '以下の方式で受信 Payload をフォーマット: ',
  },
  publishPayloadEncodedBy: {
    zh: '使用以下格式编码要发布的 Payload',
    en: 'Format Payload to Publish by',
    ja: '以下の方式で公開用 Payload をフォーマット: ',
  },
  alias: {
    zh: '别名',
    en: 'Alias',
    ja: '別名',
  },
  aliasTip: {
    zh: '为多主题设置别名时，也使用逗号分隔符（,）',
    en: 'Comma separator (,) is also used when setting aliases for multiple topics',
    ja: '複数のトピックにエイリアスを設定する場合は、カンマ区切り（,）も使用されます。',
  },
  allConnections: {
    zh: '全部数据',
    en: 'All connections',
    ja: '全ての接続',
  },
  allConnectionsTips: {
    zh: '当打开此开关后，可以导出全部数据',
    en: 'When this switch is turned on, all Connections data can be exported',
    ja: 'このスイッチをオンにすると、全ての接続のデータをエクスポートすることができます',
  },
  importData: {
    zh: '导入数据',
    en: 'Import Data',
    ja: 'インポート',
  },
  importDataTip: {
    zh: '导入完成后会断开所有连接，请手动点击连接进行恢复。',
    en: 'After import, all connections will be disconnected, please click the connect button manually to restore.',
    ja: 'インポート後、すべての接続が切断されます。復元するには、接続ボタンを手動でクリックしてください。',
  },
  importFormat: {
    zh: '导入数据格式',
    en: 'Import format',
    ja: 'フォーマット',
  },
  importConnectionsTip: {
    zh: '导入文件内容请参考导出数据生成的文件内容。<br>若 id 重复原数据将会被覆盖。',
    en: `For the content of the imported file, please refer to<br>the
    content of the file generated by the exported data.<br>
    If id duplicates the original data will be overwritten.`,
    ja: `インポートしたファイルの内容については、エクスポートされたデータで生成されたファイルの内容を参照してください。<br>
    idが重複している場合は、元のデータが上書きされます。`,
  },
  importFile: {
    zh: '导入文件',
    en: 'Import File',
    ja: 'ファイル',
  },
  readFileErr: {
    zh: '文件读取失败：',
    en: 'An error ocurred reading the file:',
    ja: '読み込み中にエラーが発生したファイル:',
  },
  fileContentRequired: {
    zh: '文件内容中必填项为空',
    en: 'Required fields in the file content are empty',
    ja: '必須フィールドに値を入力してください',
  },
  flieName: {
    zh: '文件名',
    en: 'File Name',
    ja: 'ファイル名',
  },
  uploadFileTip: {
    zh: '文件内容格式错误或为空',
    en: 'The file content is malformed or empty',
    ja: 'ファイルの内容が不正な形式または空です',
  },
  exportData: {
    zh: '导出数据',
    en: 'Export Data',
    ja: 'エクスポート',
  },
  exportFormat: {
    zh: '导出数据格式',
    en: 'Export format',
    ja: 'エクスポートフォーマット',
  },
  metaTips: {
    zh: '仅在 MQTT 5.0 中启用',
    en: 'Enabled only with MQTT 5.0',
    tr: 'Yalnızca MQTT 5.0 ile etkinleştirilir',
    ja: 'MQTT 5.0でのみ有効',
    hu: 'Csak MQTT 5.0 esetén engedélyezett',
  },
  qos0: {
    zh: '最多一次',
    en: 'At most once',
    tr: 'en fazla bir kere',
    ja: 'せいぜい一度',
    hu: 'Legfeljebb egyszer',
  },
  qos1: {
    zh: '至少一次',
    en: 'At least once',
    tr: 'En azından bir kere',
    ja: '少なくとも一度は',
    hu: 'Legalább egyszer',
  },
  qos2: {
    zh: '仅一次',
    en: 'Exactly once',
    tr: 'tam olarak bir kez',
    ja: 'ちょうど一度',
    hu: 'Pontosan egyszer',
  },
  payloadFormatIndicator: {
    zh: '有效载荷指示器',
    en: 'Payload Format Indicator',
    ja: 'ペイロードフォーマットインジケーター',
  },
  responseTopic: {
    zh: '响应主题',
    en: 'Response Topic',
    ja: '応答トピック',
  },
  correlationData: {
    zh: '对比数据',
    en: 'Correlation Data',
    ja: '相関データ',
  },
  subscriptionIdentifier: {
    zh: '订阅标识符',
    en: 'Subscription Identifier',
    ja: 'サブスクリプション識別子',
  },
  noLocal: {
    zh: '禁止本地转发',
    en: 'No Local',
    ja: 'ローカル転送禁止',
  },
  retainAsPublished: {
    zh: '发布时状态保留',
    en: 'Retain as Published',
    tr: 'Yayınlandığı Gibi Sakla',
    ja: '公開時の状態を維持',
    hu: 'Megőrzés közzétételként',
  },
  retainHandling: {
    zh: '保留消息处理',
    en: 'Retain Handling',
    ja: '保持メッセージの取り扱い',
  },
  onDisconnect: {
    zh: '服务器已主动断开连接, Reason: {reason} (Code: {reasonCode})',
    en: 'The Broker has actively disconnected, Reason: {reason} (Code: {reasonCode})',
    ja: 'サーバーから積極的に接続が切断されました, Reason: {reason} (Code: {reasonCode})',
  },
  cleanHistoryData: {
    zh: '清除历史数据',
    en: 'Clean history data',
    ja: 'クリーンな履歴データ',
  },
  cleanHistorySuccess: {
    zh: '清除历史数据成功',
    en: 'Clear history successfully',
    ja: '履歴を正常にクリアする',
  },
  wsProtocolNotAllowed: {
    zh: '出于数据安全考虑，我们提供的在线环境将不再支持使用 ws 协议。如需使用 ws 协议，我们建议您使用 {desktop} 或 {cli}，或者通过 Docker 在本地部署 {web}。有关详细信息，请参阅我们的{announcement}。',
    en: 'For data security reasons, the online environment we provide will no longer support the use of the ws protocol. If you need to use the ws protocol, we recommend that you use {desktop} or {cli}, or deploy {web} locally through Docker. For more information, please refer to our {announcement}.',
    ja: 'データセキュリティの観点から、提供されているオンライン環境では、wsプロトコルの使用をサポートしなくなります。wsプロトコルを使用する場合は、{desktop}または{cli}を使用するか、Dockerを使用して{web}をローカルにデプロイすることをお勧めします。詳細については、{announcement}をご覧ください。',
  },
  wsAnnouncement: {
    zh: '最新公告',
    en: 'latest announcement',
    ja: '最新のお知らせ',
  },
  authenticationMethod: {
    zh: '认证方法',
    en: 'Authentication Method',
    ja: '認証方法',
  },
}
