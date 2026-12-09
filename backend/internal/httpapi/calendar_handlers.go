package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

type calendarHandler struct {
	svc *service.Service
}

func parseCalendarRange(c *gin.Context) (time.Time, time.Time) {
	now := time.Now().UTC()
	from := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 2, 0)

	parse := func(raw string) (time.Time, bool) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return time.Time{}, false
		}
		if t, err := time.Parse(time.RFC3339, raw); err == nil {
			return t.UTC(), true
		}
		if t, err := time.Parse("2006-01-02", raw); err == nil {
			return t.UTC(), true
		}
		return time.Time{}, false
	}
	if t, ok := parse(c.Query("from")); ok {
		from = t
	}
	if t, ok := parse(c.Query("to")); ok {
		to = t
	}
	if to.Before(from) {
		from, to = to, from
	}
	return from, to
}

func (h *calendarHandler) list(c *gin.Context) {
	from, to := parseCalendarRange(c)
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	view, err := h.svc.Calendar(from, to, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

func (h *calendarHandler) ics(c *gin.Context) {
	from, to := parseCalendarRange(c)
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	body, err := h.svc.CalendarICS(from, to, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	filename := fmt.Sprintf("apexnexus-%s.ics", from.Format("20060102"))
	c.Header("Content-Type", "text/calendar; charset=utf-8")
	c.Header("Content-Disposition", `attachment; filename="`+filename+`"`)
	c.String(http.StatusOK, body)
}
