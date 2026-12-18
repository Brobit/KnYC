# gin-shop

A small shop API in Go with [Gin](https://gin-gonic.com): a product catalog with stock, and
orders that take items from it and add the tax. KnYC's golden repo for the Gin profile (#133).

```bash
go test ./...
PORT=8080 SHOP_TAX_PERCENT=20 go run .
```

| Route | What it does |
| --- | --- |
| `GET /health` | `{"status":"ok"}` |
| `GET /api/products` | the products |
| `POST /api/products` | adds one (`name`, `priceCents` > 0, `stock` >= 0), 400 when invalid |
| `GET /api/products/:id` | one product, 404 when unknown |
| `POST /api/orders` | `{"lines":[{"productId":1,"quantity":2}]}`, 409 when the stock is short |
| `GET /api/orders/:id` | one order with its subtotal, tax and total (cents) |

Every response has an `X-Request-ID` header.
