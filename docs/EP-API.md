# EP 账户与赛事结算

EP 属于个人账号。换队或作为雇佣兵参赛不改变已有余额。EP 没有到期日，不可转给其他账号，不计入 ELO 或比赛排名。

## 发放规则

建赛时选择 EP 奖励。首页、赛事列表和详情展示按默认倍率全程参赛的奖励范围。积分制默认 1 倍，全程 40～120 EP。赛点制默认 1.5 倍，全程 60～180 EP。管理员在赛事结束、导入最终 Overstat 数据后核对名单和个人发放值。更正时默认沿用上次实际倍率。

EP 只支持大逃杀。娱乐赛或竞技场可以选择无奖励、奖品或现金。修改模式时可同时切换奖励。旧赛事如已选择不兼容的 EP 奖励，仍可编辑其他资料或取消，无法直接复制或从筹备中开放报名。请在开赛前修正模式或奖励。已锁定奖励的场次需联系赛事组核实，系统不会按不兼容的模式结算。

完整参赛的基础奖励为 40 EP。按站内最终战队排名增加奖励，赛点冠军排第一。击杀和伤害不单独加 EP。

| 名次 | 名次奖励 | 全程 1 倍 | 全程 1.5 倍 |
| --- | ---: | ---: | ---: |
| 1 | 80 | 120 | 180 |
| 2 | 70 | 110 | 165 |
| 3 | 60 | 100 | 150 |
| 4～5 | 50 | 90 | 135 |
| 6～8 | 40 | 80 | 120 |
| 9～10 | 30 | 70 | 105 |
| 11～15 | 20 | 60 | 90 |
| 16～20 | 0 | 40 | 60 |

个人 EP =（40 + 名次奖励）× 倍率 × 实际出场局数 ÷ 全场实际局数。只对最终结果四舍五入。八局赛点制的冠军队四名选手分别出场 8、8、6、2 局时，获得 180、180、135、45 EP。

结算需要大逃杀赛事、已完成状态、终局导入记录、逐局 CSV、站内最终排名和冠军。账号按 Overstat 编号绑定，并核对正选战队的报名阵容快照。逐局按选手编号统计，未识别传奇不会漏计。只报名没有上场的人不领 EP。赛果含站外队伍、缺逐局数据、选手未绑定、同一账号匹配多名选手或出场数据不符时，整场暂缓发放。管理员须核实并解决预览中的问题，不能跳过站外队伍或用 ELO 的“按打满算”替代。

## 权限与接口

所有接口都需要登录，响应体沿用 `{data}` 和 `{error:{code,message}}`。管理接口只允许同时具有 `admin` 角色且账号 UUID 列入 `EP_MANAGER_IDS` 的用户。多个 ID 用英文逗号分隔。未配置时无人可管理 EP。商城履约权限单独授予。

| 方法 | 路径 | 用法 |
| --- | --- | --- |
| GET | `/api/me/ep` | 只看自己的余额和流水 |
| GET | `/api/me/ep/balance` | 顶栏只取自己的 `userId, available, frozen, canManageEP`，不读取流水 |
| GET | `/api/admin/ep/stats` | 仅 EP 管理员可查看全站总量，无个人明细或排名 |
| GET | `/api/admin/ep/users?q=xxx` | 按用户名、昵称或完整账号 UUID 查找。返回 `{items:[{id,username,nickname}]}`，精确匹配优先，最多 20 项 |
| GET | `/api/admin/ep/users/:id` | 按账号 UUID 核对流水及操作人 |
| POST | `/api/admin/ep/adjust` | `{userId,delta,reason,requestId}`，返回更新后的账户 |
| GET | `/api/admin/ep/tournaments` | 返回 `{items}`，只列已结束且配置 EP 的赛事，按开赛时间倒序 |
| GET | `/api/admin/ep/tournaments/:id/preview` | 只读预览，可选查询参数 `multiplier`，取 0.01～100，最多两位小数 |
| POST | `/api/admin/ep/tournaments/:id/confirm` | `{token,multiplier,reason?}`，传回预览的版本和倍率，首次偏离默认倍率或更正须填原因 |

### 运营概览

统计接口在同一份数据库快照中读取全站累计值。所有字段均为整数，空库返回全零。

| 字段 | 统计口径 |
| --- | --- |
| `accounts` | 已有 EP 账户记录的人数，含当前余额为零的账户 |
| `available`、`frozen` | 全站可用余额、预约冻结余额 |
| `credited` | 正向发放总额，包含赛事奖励、补发、手动增加和演示发放，不含退款和解冻 |
| `corrected` | 赛事更正和手动调整等扣回总额，以正数表示 |
| `earned` | 净收入，等于正向发放减去扣回 |
| `spent` | 兑换商品实际支付的 EP 减去退款，含从冻结余额支付的订单 |
| `entries` | 全部流水笔数，含冻结、解冻和退款 |
| `settlements` | 已确认发放过的赛事数，同一赛事多次更正仅计一次 |

核对时应满足 `earned = credited - corrected = available + frozen + spent`。收入和消费从流水汇总，可用及冻结余额从账户汇总。冻结或解冻只改变可用和冻结的分配。

### 账户和流水

账号搜索仅查用户名、昵称和 UUID。关键词去除首尾空白后需为 1～64 字，用户名和昵称支持不区分大小写的部分匹配，UUID 须完整输入。

两个流水查询接口都支持 `limit` 和 `offset`，默认每页 30 条，最多 100 条，从最近一笔开始。返回 `userId, available, frozen, earned, spent, canManageEP, items, total`。

- `available` 是可立即使用的 EP，`frozen` 是预约冻结的 EP，两者都不能为负。冻结和解冻不改变总余额。
- `spent` 是实际消费扣除退款，`earned` 是包含手动调整和差额更正在内的净收入。可用 + 冻结 + 净消费 = 净收入。
- `items` 中的每笔凭证包含 `id, userId, kind, reference, reason, actorId, createdAt`，以及 `availableBefore, availableDelta, availableAfter, frozenBefore, frozenDelta, frozenAfter`。非 EP 管理员看到的 `actorId` 为空。系统操作也可没有操作人。
- `settlement`、`correction` 关联赛事，`manual` 关联手动调整请求，`shop_reserve`、`shop_release`、`shop_redeem`、`shop_refund` 关联订单。应用可以通过 `reference` 找到对应记录。

手动调整的 `delta` 为非零整数，只改可用余额。原因去掉首尾空白后为 1～200 字，选手可见，避免填写隐私信息。每次新操作生成一个小写标准 UUID 作为 `requestId`，超时重试必须复用原编号和参数。相同编号重复请求只入账一次，内容变化返回 409。

### 发放与更正

赛事列表每项包含 `id, slug, title, startsAt, status, format, revision, played`。未结算时 `revision` 为 0。未导入最终赛果时 `played` 为 0，是否可以发放以预览结果为准。

预览返回 `tournamentId, title, played, defaultMultiplier, multiplier, revision, issues, canConfirm, token, rows`。`defaultMultiplier` 是赛制默认倍率，`multiplier` 是本次实际倍率。每行给出 `userId, name, teamId, teamName, rank, games, base, bonus, points, previous, delta`。其中 `base` 和 `bonus` 是折算前的参赛和排名奖励，`points` 是本次应得总数，`previous` 是上次确认的总数，`delta` 是这次实际增减。

- `revision` 是已经确认的次数。仅在 `canConfirm` 为真时提交。已发放且没有差额时，预览仍可查阅，不能再发一次。
- 首次发放的实际倍率与默认倍率不同时，以及后续每次更正，都必须提交 `reason`。原因去掉首尾空白后为 1～200 字。流水保留实际倍率，偏离默认值时同时显示默认倍率。原因会出现在相关选手的流水和站内通知中，避免填写隐私信息。
- 后端在同一事务中重新校验名单、倍率、导入版本和上次结算。确认只接收预览标识和操作信息，客户端不能填写个人发放金额。预览失效或重复确认返回 409，应先刷新。
- 重导、换绑后不会自动修改 EP。管理员重新预览并填写原因，确认后只追加增减差额。更正后不再出场的人显示为 0 局、应得 0 EP，并列出需扣回的 EP。可用余额不足以扣回时整次更正暂停，不从冻结余额扣款。
- 已发 EP 的比赛须在原赛事重导完整的最终赛果。不可删除单局、撤销导入、回退状态、取消或删除赛事。积分制总局数不得少于实际完成的局数，赛点制改回积分制时同样核对。重导缺少逐局数据、出现站外队伍、账号未绑定或名单无法核实时，保留原赛果。余额不足只阻止扣回，不阻止保存已核实的更正赛果。
- 同一份已发 EP 的 Overstat 数据只属于原赛事。导入文件改名、替换原赛果或多人同时确认，都不能把已结算过的同一份数据挪到另一场重复发放。
- 支持按同一赛事历次确认追溯。选手收到站内通知，操作记录写入管理审计。每次确认完成后重新读取预览，查看最新累计结果。

## 存储和验证

数据库自动迁移会创建 `ep_accounts`、`ep_entries`、`ep_settlements`、`ep_sources`，也可先执行 [0039_ep.sql](../backend/migrations/0039_ep.sql)。余额快照可变，流水、结算记录和赛果指纹归属只可追加。PostgreSQL 触发器阻止更新、删除及清空历史数据。应用通过 `ChangeEPTx` 在订单事务里变更 EP，失败时必须回滚整笔订单。

升级已有数据库时，系统为尚未记录指纹归属的已结算赛事补录库中仍保存的最终赛果指纹。若旧版已覆盖或撤销过原始导入，无法由现存记录还原缺失的历史指纹，需对照原始文件和备份核查。

备份应包含同一时刻的账户、流水、结算及订单表。按[部署文档](DEPLOY.md)备份整个数据库，恢复时先在空库验证。后台按表导出的业务 JSON 不包含全部商城数据，不能单独用于恢复 EP。

基础计算测试不需要数据库。设定 `EP_TEST_DATABASE_URL` 指向专用 PostgreSQL 测试库后，在 `backend` 执行 `go test ./internal/service ./internal/httpapi -run '^TestEP' -count=1`，可同时验证正式 HTTP 路由、并发扣款、重复发放、差额、退款和历史记录保护。测试会在该库创建独立的随机 schema，结束时回滚或清理。
