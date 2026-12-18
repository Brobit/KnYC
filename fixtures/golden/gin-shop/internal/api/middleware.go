package api

import (
	"strconv"
	"sync/atomic"

	"github.com/gin-gonic/gin"
)

// requestID gives every response an X-Request-ID header, counting from 1, unless the request
// brought its own.
func requestID() gin.HandlerFunc {
	var counter atomic.Int64
	return func(c *gin.Context) {
		id := c.GetHeader("X-Request-ID")
		if id == "" {
			id = strconv.FormatInt(counter.Add(1), 10)
		}
		c.Header("X-Request-ID", id)
		c.Next()
	}
}
