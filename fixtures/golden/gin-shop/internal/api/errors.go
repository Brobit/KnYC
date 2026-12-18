package api

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"example.com/gin-shop/internal/shop"
)

// respondError answers the error with its status: 404 for what doesn't exist, 409 for missing
// stock, 500 for the rest.
func respondError(c *gin.Context, err error) {
	var stock *shop.StockError
	switch {
	case errors.Is(err, shop.ErrNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": err.Error()})
	case errors.As(err, &stock):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error(), "left": stock.Left})
	default:
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
	}
}
