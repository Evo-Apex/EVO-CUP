package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"testing"
	"time"
)

// 铺设日终审的两道常驻锁：
//   1. TestGoldenVector —— 外部实现（node:crypto 与 python hmac 各算过一遍）的
//      golden 签名，钉死「跨实现互签」。v34.0.0 铺设日的真凶（VerifyRequest 拿
//      hex 串比裸摘要，逢签必拒）只有这种测试抓得住：仓库内 Sign→Verify 回环
//      两边同病相怜时是对称盲区，外部向量才照得出镜子歪没歪。
//   2. TestSignVerifyRoundTrip —— 最小回环 + nonce 重放拦截。

const (
	goldSecret = "841d24e69d40a7a38eddc1544cfc4aa589824ee3d8d1f4b09c7e29edfa236ab2"
	goldNonce  = "probe03"
	// node: crypto.createHmac('sha256', goldSecret)
	//       .update('check\n-\n1797932903650\nprobe03').digest('hex')
	goldTS  = 1797932903650
	goldSig = "95bfbf78b1d05bf563ba286d0fba9d71cbb74542000fec6b47005a33d5a018a8"
)

func TestGoldenVector(t *testing.T) {
	// 层一：canonical 串逐字节对齐契约 §5.2
	if got := CanonicalString("check", "", goldTS, goldNonce); got != "check\n-\n1797932903650\nprobe03" {
		t.Fatalf("canonical 漂移: %q", got)
	}
	// 层二：SignRequest 必须签出与 node 逐字节相同的 hex
	probe := &Request{Op: "check", TS: goldTS, Nonce: goldNonce}
	SignRequest(probe, goldSecret)
	if probe.Sig != goldSig {
		t.Fatalf("SignRequest 与外部实现不一致:\n go   =%s\n node =%s", probe.Sig, goldSig)
	}
	// 层三：全链路——现值 ts、node 同构算法签、VerifyRequest 全绿。
	// （钉死「HMAC 层比对的是 hex 编码后的摘要」——铺设日真凶就死在这：
	//  少了 hex.EncodeToString 时 hex 串 64B 比裸摘要 32B 恒不等，逢签必拒。）
	ts := time.Now().UnixMilli()
	liveNonce := goldNonce + "-live" // 签名 canonical 与请求体必须同一枚 nonce
	mac := hmac.New(sha256.New, []byte(goldSecret))
	mac.Write([]byte(CanonicalString("check", "", ts, liveNonce)))
	live := &Request{Op: "check", TS: ts, Nonce: liveNonce, Sig: hex.EncodeToString(mac.Sum(nil))}
	if err := VerifyRequest(live, goldSecret); err != nil {
		t.Fatalf("全链路（外部同构签名）FAIL: %v", err)
	}
}

func TestSignVerifyRoundTrip(t *testing.T) {
	r := &Request{Op: "status", JobID: "job-1", TS: time.Now().UnixMilli(), Nonce: "rt-0001"}
	SignRequest(r, "s3cret")
	if err := VerifyRequest(r, "s3cret"); err != nil {
		t.Fatalf("回环 FAIL: %v", err)
	}
	if err := VerifyRequest(r, "s3cret"); err == nil {
		t.Fatalf("nonce 重放应被拦")
	}
}