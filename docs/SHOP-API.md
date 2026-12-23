# EP 商城

商城使用 EP 兑换，不提供充值、转赠或抽奖。余额和冻结额由 [EP 账本](EP-API.md) 维护。所有请求使用站点既有的 `/api` 前缀和 JSON 信封。下表路径省略此公共前缀。成功返回 `{"data": ...}`，失败返回 `{"error":{"code":"...","message":"..."}}`。

## 玩家操作

| 请求 | 输入 | 成功结果 |
|---|---|---|
| `GET /shop` | 无，允许匿名 | `{brands, products, campaigns}`，只显示上架品牌、其上架商品和当前生效的宣传位 |
| `GET /shop/me` | 已登录 | `{wishlist, orders, canManage, equippedFrameId}`，依次为心愿单商品 ID、本人订单列表、商城权限和当前头像框 ID |
| `GET /shop/orders/:id/code` | 已登录，仅限已完成兑换并已付款的兑换码订单本人 | `{code}`，其他账号（含商城管理员）查询返回 404，响应头为 `Cache-Control: private, no-store` |
| `GET /shop/frame/:userId` | 允许匿名 | 仅返回 `{equippedFrameId, imageUrl}`，未佩戴时均为空字符串，不暴露其他装扮或订单 |
| `PUT /shop/frame` | `{productId: "装扮商品代号"}` 佩戴，空字符串卸下 | 与公开查询相同。仅限本人已完成的装扮订单，同一时间只能佩戴一件，下架后仍可使用订单中的图片 |
| `PUT /shop/wishlist/:id` | `{wished: true}` 收藏，`false` 移除 | `{ok: true}` |
| `POST /shop/orders` | `{productId, action, price, key, fulfillment}`，预约还要传 `confirmHours`，赞助商发货需传 `brandId` 和 `brandName`。直接兑实物时传收件信息 | 订单 |
| `POST /shop/orders/:id/confirm` | 传入预约订单的 `fulfillment`，赞助商发货另传订单的 `brandId` 和 `brandName`。确认实物时另传收件信息 | 已扣款订单 |
| `POST /shop/orders/:id/cancel` | 无，仅可取消本人预约 | 已取消订单 |
| `POST /shop/orders/:id/complete` | 无，仅实物发货后可确认收货 | 已完成订单 |

下单的 `action` 为 `redeem` 或 `reserve`。每笔请求的 `key` 在当前用户下唯一，建议使用 UUID。网络超时重试时沿用相同编号，返回原订单的当前状态。重复编号不能用于不同商品、动作或价格。收件信息包括 `recipient`、`phone`、`address`，直接放在请求对象内。仅在实物兑换或确认时收集，预约排队阶段不保存。

服务端核对价格、库存、限兑时间、用户权限和余额。更改客户端价格不会改变实际价格。价格变化、余额不足、状态冲突或缺货返回 409，前端应刷新再让选手重新决定。未认证返回 401，越权访问后台返回 403，查询他人的订单按不存在处理。商城接口不使用 HTTP 缓存。

响应丢失时，客户端可在 `GET /shop/me` 的本人订单中按 `requestId` 找回原单。该字段等于创建订单时的 `key`，只有订单本人可见。`POST /shop/orders` 或 `POST /shop/orders/:id/confirm` 重试命中已有结果时返回 `replayed: true`，保留原收件信息，不重复扣款。

## 订单与预约

`id` 是订单 UUID，`userId` 由登录账号决定。商品名称、图片、类型、品牌代号 `brandId`、品牌名 `brandName`、发货方式 `fulfillment` 和价格在下单时保存为快照。预约还保存当时的确认时限 `confirmHours`。预约期间的调价、更换发货方和调整确认时限都只影响新订单。下架不取消已有预约、订单和补货安排。

赞助商发货（`fulfillment: "sponsor"`）需要选手确认哪家赞助商接收地址。新下单从商品目录取品牌代号和品牌名称，预约确认从原订单取这两项。缺少字段返回 400，代号或名称与服务端不一致时返回 409。发货必须按订单中确认的品牌处理。旧订单若缺少原赞助商快照，不能确认、查看地址或发货。选手可取消预约，待发货实物由商城管理员撤单退款。

| 状态 | 库存与 EP | 后续操作 |
|---|---|---|
| `queued` 排队中 | 按快照价将可用余额转到冻结，`position` 为从 1 开始的队列位次 | 等到本批发放，或自行取消 |
| `ready` 待确认 | 已独占一件库存，EP 仍冻结，`expiresAt` 为截止时间 | 确认兑换或取消 |
| `expired` 已过期 | 解冻 EP，名额优先顺延给下一人 | 可重新预约 |
| `pending` 待发货 | 实物已扣款 | 管理员发货或取消退款 |
| `shipped` 已发货 | 订单带 `carrier`、`tracking` | 选手确认收货 |
| `completed` 已完成 | 实物已收货，或数字权益已发放 | 本人通过单独的取码接口查看或复制已发兑换码 |
| `cancelled` 已取消 | 预约解冻，待发货实物退回 EP 和库存 | 已退款订单保留原付款时间 `paidAt` |

有现货直接兑换。缺货时须有明确的计划库存、日期和批量才可预约。队列按成功登记的先后顺序分配，等候人数不能超过计划库存和配置的预约人数上限。预约成功后可在订单中查看，不需要反复抢兑。刚产生的新库存优先分给队首，有剩余现货且商品可见时，向心愿单选手发送补货通知。已预留的名额不计入可用余量。

服务启动时和每分钟检查到期预约及应释放的库存。补发错过的批次时用原计划计算下一次日期，收到资格的选手从实际分配时起算确认时限。前端到期后不允许确认，最迟在下一次成功检查后解冻。取消和过期均会递补。已支付、已发货等订单不会因超时而被回收。

付款、库存扣减、兑换码分配、订单以及 EP 流水位于同一事务内，失败全部回滚。下单、释放库存与退款按商品串行。账号余额另有行锁，防止跨商品重复消费。统计消费只计入已付款且未退款的订单，冻结不计消费。账号有未处理订单、EP 余额或已有 EP 流水时，删除会返回冲突。应停用账号，保留历史交易以便退款或更正赛果。

## 运营接口

商城管理要求后台权限及 `SHOP_MANAGER_IDS` 单独授权。EP 调整与赛事结算由独立的 `EP_MANAGER_IDS` 控制。两者均使用管理员账号 UUID，按逗号分隔。

| 请求 | 用法 |
|---|---|
| `GET /admin/shop` | 返回全部 `brands`、`products`、`campaigns`、最近 100 笔 `orders` 和 `stats`（总订单数 `orders`、净消费 `spent`、待发货 `pending`、排队 `queued`） |
| `GET /admin/shop/orders` | 用 `status` 过滤，`limit` 默认 50、最大 100，`offset` 从 0 起，返回 `{orders,total}` |
| `PUT /admin/shop/brands/:id` | 完整新增或更新品牌，返回保存后的品牌 |
| `PUT /admin/shop/products/:id` | 完整新增或更新商品，返回保存后的商品 |
| `PUT /admin/shop/campaigns/:id` | 完整新增或编辑宣传位，切换 `active` 可启用和下架 |
| `POST /admin/shop/products/:id/codes` | `{codes: [...]}` 批量导入 1 至 1000 个不重复的码，自动增加现货，存在重复则整批撤回 |
| `POST /admin/shop/products/:id/release` | `{quantity, key}` 提前从计划库存释放指定数量。相同操作人和请求编号不会重复释放 |
| `POST /admin/shop/orders/:id/claim` | 明确领取待发货实物，返回 `{claimId}`。同一人重复领取返回原编号，其他人收到 409 |
| `GET /admin/shop/orders/:id/shipping` | 仅领取人可读，记录访问审计。读取不会自动领取 |
| `POST /admin/shop/orders/:id/release` | 领取人提交 `{claimId, unshipped: true}` 放回订单，确认未寄出且没有人在代为发货 |
| `POST /admin/shop/orders/:id/takeover` | `{claimId, verified: true, reason}`。原处理人失去权限时，核实寄送状态后方可接管，返回新的 `{claimId}` |
| `POST /admin/shop/orders/:id/ship` | 领取人提交 `{claimId, carrier, tracking}` 确认已寄出，通知买家并删除收件信息 |
| `POST /admin/shop/orders/:id/cancel` | 未领取时提交 `{reason}`，已领取时须由领取人附上 `claimId`。撤销待发货实物，追加退款流水、归还库存并删除收件信息 |

### 多人办理发货

后台订单列表 `GET /admin/shop/orders` 为已领取的待发货单附加 `shippingClaim`，包含领取编号 `claimId`、是否本人领取 `mine`、处理人账号 `username` 和是否可接管 `canTakeOver`。玩家订单不含这些信息。领取、放回和接管都保留 `pending` 状态，不改库存或 EP。领取与发货、撤单共用订单行锁，换人和重新领取会生成新编号。旧窗口收到 409 时刷新列表并核对寄送情况。

1. 每名管理员使用独立账号，先点「办理发货」领取，再按下单时确认的发货方安排寄送。关闭窗口、退出登录或长时间未处理都不自动放回。本人可点「继续发货」恢复原单。
2. 需要交接时，原处理人先确认未寄出，并撤回仓库或赞助商处的发货委托，再点「放回订单」。其他人可重新领取。已寄出仅补录原运单，切勿再寄或退款。
3. 原处理人离职时先停用账号，或撤销管理员角色、从所有服务实例的 `SHOP_MANAGER_IDS` 移除并使配置生效。即使原处理人已无权限，普通领取也不会覆盖旧记录。新处理人须与发货方核对是否已寄出、是否仍在安排寄送，再点「核实接管」并填写原因。情况不明时暂缓操作。

领取、放回、接管、读取地址、发货和退款均写入审计。接管和撤单原因限 1 至 200 字，不填地址、电话或运单等敏感信息。已有数据库升级后，原待发货单初始为未领取，首次办理前应核对旧单是否已线下寄送。

### 品牌与宣传位

品牌、商品和宣传位的 `id` 使用 1 至 64 个小写字母、数字或连字符，首字符不能为连字符。编辑时需原样传回 `updatedAt`，否则拒绝覆盖其他管理员或玩家兑换后产生的变化。图片使用 HTTPS 或站内 `/assets/`、`/uploads/` 地址，外部跳转仅允许 HTTPS。地址最长 512 字。未填写的可选地址传空字符串。

品牌包含 `name`、`logoUrl`、`coverUrl`（封面）、`website`（官网）、`storeUrl`（官方旗舰店）、`description`、`sort`、`active`。按展示顺序将已公开赛事的 UUID 放入 `eventIds`，同一赛事只选一次。可选赛事来自 `GET /tournaments`，状态为 `registering`、`checkin`、`ongoing` 或 `finished`。查询时用当前赛事资料生成 `events` 数组，每项仅有 `id`、`title`、`startsAt` 和 `slug`。赛事撤回、取消、删除后，公开和后台目录都过滤对应的赛事和编号。

| 宣传位字段 | 含义 |
|---|---|
| `brandId`、`productId` | 指定品牌。可选填同品牌商品，未关联商品时传空字符串。商品换品牌前先解除关联 |
| `title`、`subtitle` | 必填标题最多 100 字，可选副标题最多 180 字 |
| `imageUrl`、`linkUrl` | 宣传背景图和可选外链。未关联商品时需提供背景图或品牌封面。有宣传位依赖品牌封面时，先补图或关联商品再清空封面 |
| `startsAt`、`endsAt` | RFC 3339 时间，均可为 `null` 表示该端不限。开始时生效，结束时停止，结束须晚于开始 |
| `active`、`sort` | 启用后需符合时间条件，品牌及关联商品也均上架才公开。按排序值和代号升序显示。后台始终保留全部宣传位 |

### 商品配置

| 字段 | 含义 |
|---|---|
| `brandId`、`name`、`subtitle`、`description`、`imageUrl`、`category` | 品牌代号、商品名、副标题、详情、商品图与分类 |
| `gallery`、`detailUrl`、`buyUrl` | 主图以外最多 8 张图片的地址数组、产品介绍长图、品牌官方购买链接，均可选 |
| `deliveryNote`、`displayTier` | 发货说明最多 1000 字。展示等级为 `standard`（默认）、`premium`、`flagship` 或 `limited`，不影响库存、预约与 EP |
| `kind` 与 `fulfillment` | `physical` 实物支持平台 `platform` 或赞助商 `sponsor`，`code` 兑换码和 `cosmetic` 装扮均为 `auto`。商品类型创建后不变 |
| `price` | 正整数 EP |
| `stock`、`planned` | 可立即兑换的余量和已落实但未释放的数量。兑换码以零库存创建，导入后可在两者之间分配，不能凭空改总数 |
| `nextReleaseAt`、`batchSize`、`releaseDays` | RFC 3339 补货日期、每批件数、间隔天数。间隔 0 为按北京时间逐月补货，短月临时落在月末，之后回到原定日期。只改时分保留原定日期，改日历日期后使用新的计划日。无定期计划可留空日期并手动释放 |
| `reservable`、`maxQueue`、`confirmHours` | 是否允许预约、队列上限（0 仅按计划容量）、每次确认时限（默认 48 小时） |
| `limitDays` | 同一选手两次兑换间隔天数，0 不限。装扮只允许持有一份，已完成的订单作为归属记录 |
| `sort`、`active`、`featured` | 按排序值从小到大陈列、是否上架、是否主推 |
| `queueSize`、`wishCount`、`redeemed` | 目录返回的实时等待人数、心愿单人数和已兑换未退款的数量 |

## 数据保护和测试

兑换码和收件信息分别存于 `shop_codes` 与 `shop_shippings`，数据库和备份应限制访问。订单列表和操作回执均不返回卡密及收件信息。收件信息仅保留至发货或撤单，已发码仍需让买家查阅。操作日志保留管理员身份、目标和操作结果，不写入地址与明码。

选手点击「查看」或「复制」才读取兑换码。页面不将明码写入查询缓存或浏览器存储。明码展示 30 秒，在页面隐藏或离开时提前收起。复制会写入用户自己的系统剪贴板，页面隐藏不会清理剪贴板。网关和应用日志均不应记录卡密导入请求体和取码响应体。

数据库启动自动迁移。使用手动 SQL 的站点依次执行 `0039_ep.sql` 和 `0040_shop.sql`。网站后台旧版 JSON 备份未涵盖 EP 及商城表，恢复时需使用包含账本、余额、库存、订单及兑换码的同一份 PostgreSQL 整库备份。

在 `backend` 目录执行 `go test ./internal/service ./internal/httpapi -run '^TestShop'`。配置 `SHOP_TEST_DATABASE_URL` 为以 `_test` 结尾的专用 PostgreSQL 库后，还会验证并发扣款、防超卖、重复确认、到期递补、撤单、个人数据访问边界、旧商品升级、赛事公开状态和宣传位生效时间。每次测试使用独立 schema。
