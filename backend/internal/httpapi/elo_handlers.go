package httpapi

import (
	"net/http"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/gin-gonic/gin"
)

// eloHandler 是后台「ELO」页：导入 Overstat 的 CSV、撤销、绑定账号、手动改分。权限都在 service 里判（elo.manage）。
type eloHandler struct {
	svc *service.Service
}

func (h *eloHandler) imports(c *gin.Context) {
	items, err := h.svc.OverstatImports(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *eloHandler) preview(c *gin.Context) { h.run(c, http.StatusOK, h.svc.PreviewOverstatImport) }

func (h *eloHandler) confirm(c *gin.Context) {
	h.run(c, http.StatusCreated, h.svc.ConfirmOverstatImport)
}

func (h *eloHandler) run(c *gin.Context, status int, do func(*model.User, service.OverstatImportInput) (*service.OverstatPreview, error)) {
	var in service.OverstatImportInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := do(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, status, view)
}

func (h *eloHandler) detail(c *gin.Context) {
	view, players, err := h.svc.OverstatImportDetail(currentUser(c), c.Param("id"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"import": view, "players": players})
}

func (h *eloHandler) undo(c *gin.Context) {
	h.done(c, h.svc.DeleteOverstatImport(currentUser(c), c.Param("id")))
}

// ledger 下载分数表：?import=某一场&when=before|after，不带参数是现在的分数。
func (h *eloHandler) ledger(c *gin.Context) {
	_, body, err := h.svc.EloLedger(currentUser(c), c.Query("import"), c.Query("when") == "before")
	if err != nil {
		respondError(c, err)
		return
	}
	c.Header("Content-Disposition", `attachment; filename="elo.csv"`)
	c.Data(http.StatusOK, "text/csv; charset=utf-8", body)
}

func (h *eloHandler) players(c *gin.Context) {
	items, err := h.svc.EloPlayers(currentUser(c), c.Query("q"), c.Query("unbound") == "1")
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *eloHandler) adminAccounts(c *gin.Context) {
	items, err := h.svc.AdminOverstatAccounts(currentUser(c), c.Param("id"))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *eloHandler) replaceAccount(c *gin.Context) {
	var in struct {
		OldID string `json:"oldId"`
		Link  string `json:"link"`
	}
	if !bindJSON(c, &in) {
		return
	}
	h.done(c, h.svc.ReplaceOverstatAccount(currentUser(c), c.Param("id"), in.OldID, in.Link))
}

func (h *eloHandler) bind(c *gin.Context) {
	var in struct {
		ExpectedUserID *string `json:"expectedUserId"`
		UserID         string  `json:"userId"`
	}
	if !bindJSON(c, &in) {
		return
	}
	h.done(c, h.svc.BindOverstatPlayer(currentUser(c), c.Param("id"), in.UserID, in.ExpectedUserID))
}

func (h *eloHandler) adjustments(c *gin.Context) {
	items, err := h.svc.EloAdjustments(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *eloHandler) adjust(c *gin.Context) {
	var in service.EloAdjustmentInput
	if !bindJSON(c, &in) {
		return
	}
	h.done(c, h.svc.AdjustElo(currentUser(c), in))
}

func (h *eloHandler) undoAdjust(c *gin.Context) {
	h.done(c, h.svc.DeleteEloAdjustment(currentUser(c), c.Param("id")))
}

func (h *eloHandler) done(c *gin.Context, err error) {
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}

// myOverstat 处理 GET /api/me/overstat：选手的 Overstat 账号（管理员后台填写，选手侧只读）。
func (h *eloHandler) myOverstat(c *gin.Context) { h.respondMyOverstat(c, http.StatusOK) }

// adminSetOverstat 处理 POST /api/admin/elo/accounts：管理员替选手填 Overstat 账号（选手侧只读）。
func (h *eloHandler) adminSetOverstat(c *gin.Context) {
	var in struct {
		UserID string `json:"userId"`
		Link   string `json:"link"`
	}
	if !bindJSON(c, &in) {
		return
	}
	h.done(c, h.svc.AdminSetOverstatAccount(currentUser(c), in.UserID, in.Link))
}

func (h *eloHandler) respondMyOverstat(c *gin.Context, status int) {
	items, err := h.svc.MyOverstatAccounts(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, status, gin.H{"items": items, "limit": service.MaxOverstatAccounts})
}

// claims / reviewClaim 处理 /api/admin/elo/claims：确认或驳回选手填的 Overstat 账号。
func (h *eloHandler) claims(c *gin.Context) {
	items, err := h.svc.OverstatClaims(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

func (h *eloHandler) reviewClaim(c *gin.Context) {
	var in struct {
		Approve bool   `json:"approve"`
		Note    string `json:"note"`
	}
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.ReviewOverstatClaim(currentUser(c), c.Param("id"), in.Approve, in.Note); err != nil {
		respondError(c, err)
		return
	}
	h.claims(c)
}
