package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

func TestShopLostReceipt(t *testing.T) {
	f := shopFixtureFor(t, false)
	p := f.product("receipt", model.ShopPhysical, 2)
	buyer := f.user(300)
	in := shopPurchase(p)
	created, err := f.CreateShopOrder(buyer, in)
	f.must(err)
	if created.Replayed || created.RequestID != "" {
		t.Fatal("新订单回执状态异常")
	}
	in.Address = "重复请求里的其他地址"
	retry, err := f.CreateShopOrder(buyer, in)
	f.must(err)
	if !retry.Replayed || retry.ID != created.ID {
		t.Fatal("未识别同一订单的重试")
	}
	f.balance(buyer, 200, 0, 100)
	var address model.ShopShipping
	f.must(f.DB.Where("order_id=?", created.ID).Take(&address).Error)
	if address.Address == in.Address {
		t.Fatal("重试不得静默更改原收货信息")
	}
	own, err := f.MyShop(buyer)
	f.must(err)
	if len(own.Orders) != 1 || own.Orders[0].RequestID != in.Key {
		t.Fatal("本人无法按原请求号找回订单")
	}
	foreign, err := f.MyShop(f.user(10))
	f.must(err)
	if len(foreign.Orders) > 0 {
		t.Fatal("其他账号不可查该订单")
	}
	dashboard, err := f.ShopAdmin(f.admin)
	f.must(err)
	for _, o := range dashboard.Orders {
		if o.RequestID != "" {
			t.Fatal("后台列表不可见请求号")
		}
	}
}
