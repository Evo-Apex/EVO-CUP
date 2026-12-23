package service

import (
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/gorm/clause"
)

// ShopFrameView 对外只提供此刻佩戴的装扮信息，不公开订单或用户收藏。
type ShopFrameView struct {
	EquippedFrameID string `json:"equippedFrameId"`
	ImageURL        string `json:"imageUrl"`
}

func (s *Service) ShopFrame(userID string) (*ShopFrameView, error) {
	id, err := uuid.Parse(userID)
	if err != nil {
		return nil, BadRequest("选手编号无效")
	}
	var view ShopFrameView
	err = s.DB.Table("shop_frames f").
		Joins("JOIN shop_orders o ON o.id=f.order_id AND o.user_id=f.user_id").
		Select("o.product_id AS equipped_frame_id, o.image_url").
		Where("f.user_id=? AND o.kind=? AND o.status=?", id, model.ShopCosmetic, model.ShopCompleted).
		Scan(&view).Error
	return &view, err
}

func (s *Service) SetShopFrame(actor *model.User, productID string) (*ShopFrameView, error) {
	if actor == nil || actor.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	if productID == "" {
		err := s.DB.Where("user_id=?", actor.ID).Delete(&model.ShopFrame{}).Error
		return &ShopFrameView{}, err
	}
	if !shopSlug.MatchString(productID) {
		return nil, BadRequest("头像框代号不正确")
	}
	// 已完成的数字装扮不能退款或转让。这个订单也是下架后保留穿戴资格的凭据。
	var order model.ShopOrder
	q := s.DB.Select("id", "image_url").Where("user_id=? AND product_id=? AND kind=? AND status=?",
		actor.ID, productID, model.ShopCosmetic, model.ShopCompleted).Limit(1).Find(&order)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected == 0 {
		return nil, Forbidden("你还没有这款头像框")
	}
	frame := model.ShopFrame{UserID: actor.ID, OrderID: order.ID, UpdatedAt: time.Now().UTC()}
	err := s.DB.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "user_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"order_id", "updated_at"}),
	}).Create(&frame).Error
	return &ShopFrameView{EquippedFrameID: productID, ImageURL: order.ImageURL}, err
}
