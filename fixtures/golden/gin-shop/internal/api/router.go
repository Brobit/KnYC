package api

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"example.com/gin-shop/internal/shop"
)

// NewRouter builds the engine with its middleware and routes.
func NewRouter(catalog shop.Catalog, orders *shop.OrderService) *gin.Engine {
	h := &Handlers{catalog: catalog, orders: orders}
	r := gin.New()
	r.Use(gin.Recovery(), requestID())

	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	api := r.Group("/api")
	products := api.Group("/products")
	products.GET("", h.listProducts)
	products.POST("", h.addProduct)
	products.GET("/:id", h.getProduct)

	api.POST("/orders", h.placeOrder)
	api.GET("/orders/:id", h.getOrder)
	return r
}
