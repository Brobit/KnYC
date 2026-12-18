package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"example.com/gin-shop/internal/shop"
)

func newTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	catalog := shop.NewMemoryCatalog()
	return NewRouter(catalog, shop.NewOrderService(catalog, 20))
}

func send(r http.Handler, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestHealthHasARequestID(t *testing.T) {
	w := send(newTestRouter(), "GET", "/health", "")
	if w.Code != http.StatusOK || w.Header().Get("X-Request-ID") != "1" {
		t.Fatalf("got %d %q", w.Code, w.Header().Get("X-Request-ID"))
	}
}

func TestAddProductValidatesTheBody(t *testing.T) {
	r := newTestRouter()
	if w := send(r, "POST", "/api/products", `{"name":"Mug"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("got %d, want 400", w.Code)
	}
	w := send(r, "POST", "/api/products", `{"name":"Mug","priceCents":900,"stock":3}`)
	var p shop.Product
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &p) != nil || p.ID != 1 {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
}

func TestGetProduct(t *testing.T) {
	r := newTestRouter()
	send(r, "POST", "/api/products", `{"name":"Mug","priceCents":900,"stock":3}`)
	if w := send(r, "GET", "/api/products/1", ""); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"name":"Mug"`) {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	if w := send(r, "GET", "/api/products/9", ""); w.Code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", w.Code)
	}
	if w := send(r, "GET", "/api/products/abc", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("got %d, want 400", w.Code)
	}
}

func TestPlaceOrderAndReadItBack(t *testing.T) {
	r := newTestRouter()
	send(r, "POST", "/api/products", `{"name":"Mug","priceCents":900,"stock":3}`)
	w := send(r, "POST", "/api/orders", `{"lines":[{"productId":1,"quantity":2}]}`)
	var order shop.Order
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &order) != nil || order.TotalCents != 2160 {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	if w := send(r, "GET", "/api/orders/1", ""); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"totalCents":2160`) {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
}

func TestPlaceOrderWithoutStock(t *testing.T) {
	r := newTestRouter()
	send(r, "POST", "/api/products", `{"name":"Mug","priceCents":900,"stock":1}`)
	if w := send(r, "POST", "/api/orders", `{"lines":[{"productId":1,"quantity":2}]}`); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"left":1`) {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	if w := send(r, "POST", "/api/orders", `{"lines":[]}`); w.Code != http.StatusBadRequest {
		t.Fatalf("got %d, want 400", w.Code)
	}
}
