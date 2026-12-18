// Command gin-shop serves the shop API.
package main

import (
	"log"

	"example.com/gin-shop/internal/api"
	"example.com/gin-shop/internal/config"
	"example.com/gin-shop/internal/shop"
)

func main() {
	cfg := config.FromEnv()
	catalog := shop.NewMemoryCatalog()
	orders := shop.NewOrderService(catalog, cfg.TaxPercent)
	router := api.NewRouter(catalog, orders)
	log.Printf("gin-shop listening on %s", cfg.Addr())
	log.Fatal(router.Run(cfg.Addr()))
}
