package service

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

// secondShipper / thirdShipper：两名非 admin 发货员，商城权经个人覆盖行发放
// （波 P31——env 名单退役后，「谁在管发货」就是 user_permissions 表里的行）。
func (f *shopFixture) secondShipper() *model.User {
	manager := f.user(0)
	f.grantShop(manager)
	return manager
}

func (f *shopFixture) thirdShipper() *model.User {
	shipper := f.user(1)
	f.grantShop(shipper)
	return shipper
}

func TestShopPostgresShippingClaim(t *testing.T) {
	f := shopFixtureFor(t, true)
	admin, other := f.admin, f.secondShipper()
	third := f.thirdShipper()
	user := f.user(100)
	in := shopPurchase(f.product("claim", model.ShopPhysical, 1))
	order, err := f.CreateShopOrder(user, in)
	f.must(err)
	id := order.ID
	dispatch := ShopDispatch{Carrier: "测试快递", Tracking: "CLAIM-DEMO"}
	_, err = f.ShipShopOrder(admin, id, dispatch)
	f.expect(err, 409)
	for _, actor := range []*model.User{admin, other} {
		shipping, err := f.ShopShipping(actor, id)
		f.expect(err, 409)
		if shipping != nil {
			t.Fatal("未领取应完全隐藏地址")
		}
	}
	// 两人同时操作各自的多个窗口；一个账号完成领取，只有该账号可以恢复同一编号。
	type attempt struct {
		actor *model.User
		claim string
		err   error
	}
	start := make(chan struct{})
	results := make(chan attempt, 12)
	for i := 0; i < cap(results); i++ {
		actor := []*model.User{other, third}[i%2]
		go func() {
			<-start
			claim, err := f.ClaimShopOrder(actor, id, nil)
			results <- attempt{actor, claim, err}
		}()
	}
	close(start)
	var winner, loser *model.User
	var token string
	success := 0
	for i := 0; i < cap(results); i++ {
		r := <-results
		if r.err != nil {
			f.expect(r.err, 409)
			if r.claim != "" || loser != nil && loser != r.actor {
				t.Fatal("抢单结果不一致")
			}
			loser = r.actor
			continue
		}
		if r.claim == "" || winner != nil && (winner != r.actor || r.claim != token) {
			t.Fatal("同一笔订单出现多次领取")
		}
		winner, token = r.actor, r.claim
		success++
	}
	if success != 6 || loser == winner || loser == nil {
		t.Fatal("应有且仅有一名处理人")
	}
	// 长时间无操作不改变归属。
	f.must(f.DB.Model(&model.ShopOrder{}).Where("id=?", id).UpdateColumn("updated_at", time.Now().Add(-90*24*time.Hour)).Error)
	_, err = f.ClaimShopOrder(loser, id, nil)
	f.expect(err, 409)
	_, err = f.ShopShipping(loser, id)
	f.expect(err, 409)
	addr, err := f.ShopShipping(winner, id)
	f.must(err)
	if addr.Address != in.Address {
		t.Fatal("领取人未能查看收货地址")
	}
	dispatch.ClaimID = token
	_, err = f.ShipShopOrder(loser, id, dispatch)
	f.expect(err, 409)
	_, err = f.RefundShopOrder(loser, id, "不应退款", token)
	f.expect(err, 409)
	_, err = f.RefundShopOrder(loser, id, "不应退款", "")
	f.expect(err, 409)
	f.expect(f.ReleaseShopClaim(loser, id, token, true), 409)
	f.expect(f.ReleaseShopClaim(winner, id, token, false), 400)
	takeover := &ShopTakeover{ClaimID: token, Verified: true, Reason: "核对仓库记录"}
	_, err = f.ClaimShopOrder(loser, id, takeover)
	f.expect(err, 409)
	f.balance(user, 0, 0, 100)

	me, err := f.MyShop(user)
	f.must(err)
	body, err := json.Marshal(me)
	f.must(err)
	for _, secret := range []string{token, winner.ID, winner.Username, in.Phone, in.Address, "shippingClaim", "claimedBy", "claimId"} {
		if strings.Contains(string(body), secret) {
			t.Fatalf("个人订单泄露发货处理信息")
		}
	}
	f.must(f.ReleaseShopClaim(winner, id, token, true))
	_, err = f.ShopShipping(winner, id)
	f.expect(err, 409)
	next, err := f.ClaimShopOrder(winner, id, nil)
	f.must(err)
	if next == token {
		t.Fatal("重新领取必须使用新编号")
	}
	f.expect(f.ReleaseShopClaim(winner, id, token, true), 409)
	_, err = f.ShipShopOrder(winner, id, dispatch)
	f.expect(err, 409)
	_, err = f.RefundShopOrder(winner, id, "旧窗口退款", token)
	f.expect(err, 409)

	// 撤销商城授权后，仍需显式核实接管，普通领取不能覆盖原处理人。
	f.must(f.DB.Model(&model.User{}).Where("id=?", winner.ID).Update("status", "suspended").Error)
	_, err = f.ShopShipping(winner, id)
	f.expect(err, 403)
	_, err = f.RefundShopOrder(winner, id, "停用账号", next)
	f.expect(err, 403)
	_, err = f.ShipShopOrder(winner, id, ShopDispatch{ClaimID: next, Carrier: "测试快递", Tracking: "DEMO"})
	f.expect(err, 403)
	f.must(f.DB.Model(&model.User{}).Where("id=?", winner.ID).Update("status", "active").Error)
	f.revokeShop(winner)
	_, err = f.ShopShipping(winner, id)
	f.expect(err, 403)
	_, err = f.ClaimShopOrder(loser, id, nil)
	f.expect(err, 409)
	_, err = f.ClaimShopOrder(loser, id, takeover)
	f.expect(err, 409)
	takeover.ClaimID = next
	takeover.Verified = false
	_, err = f.ClaimShopOrder(loser, id, takeover)
	f.expect(err, 400)
	takeover.Verified = true
	transfer, err := f.ClaimShopOrder(loser, id, takeover)
	f.must(err)
	if transfer == next || transfer == "" {
		t.Fatal("未重置领取编号")
	}
	f.grantShop(winner)
	dispatch.ClaimID = next
	_, err = f.ShipShopOrder(winner, id, dispatch)
	f.expect(err, 409)
	_, err = f.ShopShipping(winner, id)
	f.expect(err, 409)
	_, err = f.RefundShopOrder(loser, id, "核实未寄出退款", transfer)
	f.must(err)
	f.balance(user, 100, 0, 0)
	var final model.ShopOrder
	f.must(f.DB.Where("id=?", id).Take(&final).Error)
	if final.Status != model.ShopCancelled || final.ClaimID != nil || final.ClaimedBy != nil {
		t.Fatal("退款未清除领取")
	}
	var logs []model.AuditLog
	f.must(f.DB.Where("target_id=?", id).Find(&logs).Error)
	counts := map[string]int{}
	for _, row := range logs {
		counts[row.Action]++
		if strings.Contains(row.Detail, in.Phone) || strings.Contains(row.Detail, in.Address) {
			t.Fatal("操作日志包含收件信息")
		}
	}
	for action, n := range map[string]int{"shipping.claim": 2, "shipping.read": 1, "shipping.release": 1, "shipping.takeover": 1, "refund": 1} {
		if counts["shop."+action] != n {
			t.Errorf("审计 %s 记录数量错误，实际 %d", action, counts["shop."+action])
		}
	}
}

func TestShopPostgresShippingRaces(t *testing.T) {
	f := shopFixtureFor(t, false)
	second := f.secondShipper()
	p := f.product("collision", model.ShopPhysical, 8)
	for i := 0; i < 8; i++ {
		user := f.user(100)
		order, err := f.CreateShopOrder(user, shopPurchase(p))
		f.must(err)
		id := order.ID
		start := make(chan struct{})
		refund := make(chan error, 1)
		go func() {
			<-start
			_, err := f.RefundShopOrder(second, id, "未领取撤单", "")
			refund <- err
		}()
		close(start)
		claimID, claimErr := f.ClaimShopOrder(f.admin, id, nil)
		refundErr := <-refund
		if refundErr == nil {
			f.expect(claimErr, 409)
			f.balance(user, 100, 0, 0)
			continue
		}
		f.expect(refundErr, 409)
		f.must(claimErr)
		f.balance(user, 0, 0, 100)
		released := make(chan error, 1)
		go func() { released <- f.ReleaseShopClaim(f.admin, id, claimID, true) }()
		_, shipErr := f.ShipShopOrder(f.admin, id, ShopDispatch{ClaimID: claimID, Carrier: "模拟", Tracking: uuid.NewString()})
		releaseErr := <-released
		if shipErr == nil {
			f.expect(releaseErr, 409)
		} else {
			f.expect(shipErr, 409)
			f.must(releaseErr)
		}
		var row model.ShopOrder
		f.must(f.DB.Where("id=?", id).Take(&row).Error)
		if row.ClaimID != nil || row.ClaimedBy != nil || (row.Status == model.ShopShipped) != (shipErr == nil) {
			t.Fatal("放回与发货的竞争出现错误结果")
		}
	}
}
