# 脱敏观察值摘录

[实验索引](README.md) · 先按场景阅读 [网关解释](gateway.md)、[账本说明](money-ledger.md) 和 [支付说明](payments.md)。

只保留隔离实验中影响结论的字段和控制台输出。JSON 重新排版，随机的子请求标识替换成 `<child>`，未出现的 cost 表示原始对象中无此键。所有标识、金额和模型均为测试数据。这里不包含可执行程序、网络凭据、原始提示词、私有端点或真实订单。

## Bifrost R3 目录首项

```json
{
  "id": "openai/lab-a",
  "context_length": 32768,
  "max_input_tokens": 32768,
  "max_output_tokens": 4096,
  "pricing": {
    "prompt": "0.0000020000",
    "completion": "0.0000100000",
    "input_cache_read": "0.0000005000",
    "input_cache_write": "0.0000025000"
  },
  "additional_attributes": {
    "rk_basis": "CNY/1M",
    "rk_cost_currency": "USD",
    "rk_default": "1",
    "rk_enabled": "1",
    "rk_id": "credit-a",
    "rk_input": "18.72",
    "rk_label": "示例 a",
    "rk_output": "93.6",
    "rk_protocol": "chat",
    "rk_read": "4.68",
    "rk_rev": "R3",
    "rk_route_group": "rg1",
    "rk_write": "23.40"
  },
  "owned_by": "fake"
}
```

## 根日志、子日志与凭证作用域

```json
[
  {
    "id": "call-missing01",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "stream": false,
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-missing01",
      "lab_org": "a"
    }
  },
  {
    "id": "call-breaksse01",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "error",
    "number_of_retries": 0,
    "fallback_index": 0,
    "stream": true,
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-breaksse01",
      "lab_org": "a"
    }
  },
  {
    "id": "call-missingsse01",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0,
    "stream": true,
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-missingsse01",
      "lab_org": "a"
    }
  },
  {
    "id": "call-sse01",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": true,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-sse01",
      "lab_org": "a"
    }
  },
  {
    "id": "<child>",
    "parent_request_id": "call-fail1",
    "provider": "openai",
    "model": "lab-b",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 1,
    "cost": 0.005,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.003,
        "input_cost_details": {
          "text_cost": 0.003
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.005
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-fail1",
      "lab_org": "a"
    }
  },
  {
    "id": "call-fail1",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "error",
    "number_of_retries": 1,
    "fallback_index": 0,
    "stream": false,
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-fail1",
      "lab_org": "a"
    }
  },
  {
    "id": "call-retry1",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 1,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-retry1",
      "lab_org": "a"
    }
  },
  {
    "id": "call-upcost",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.009,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "total_cost": 0.009
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-upcost",
      "lab_org": "a"
    }
  },
  {
    "id": "call-cache",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.0034,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_read_tokens": 400,
        "cached_tokens": 400,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.0013999999999999998,
        "input_cost_details": {
          "text_cost": 0.0012,
          "cached_read_cost": 0.00019999999999999998
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.0034
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-cache",
      "lab_org": "a"
    }
  },
  {
    "id": "call-allowed",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-b",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.005,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.003,
        "input_cost_details": {
          "text_cost": 0.003
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.005
      }
    },
    "virtual_key_id": "vk-lab-b",
    "metadata": {
      "call": "call-allowed",
      "lab_org": "b"
    }
  },
  {
    "id": "call-denied",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "error",
    "number_of_retries": 0,
    "fallback_index": 0,
    "stream": false,
    "virtual_key_id": "vk-lab-b",
    "metadata": {
      "call": "call-denied",
      "lab_org": "b"
    }
  },
  {
    "id": "call-normal",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-normal",
      "lab_org": "a"
    }
  },
  {
    "id": "call-override2",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.01,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.008,
        "input_cost_details": {
          "text_cost": 0.008
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.01
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-override2",
      "lab_org": "a"
    }
  },
  {
    "id": "call-overrideupcost",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.009,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "total_cost": 0.009
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-overrideupcost",
      "lab_org": "a"
    }
  },
  {
    "id": "call-slowchange",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-slowchange",
      "lab_org": "a"
    }
  },
  {
    "id": "call-variant-user2",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-user2",
    "metadata": {
      "call": "call-variant-user2",
      "lab_org": "a",
      "lab_user": "user2"
    }
  },
  {
    "id": "call-variant-user1",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-user1",
    "metadata": {
      "call": "call-variant-user1",
      "lab_org": "a",
      "lab_user": "user1"
    }
  },
  {
    "id": "call-variant-pool",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.004,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.002,
        "input_cost_details": {
          "text_cost": 0.002
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.004
      }
    },
    "virtual_key_id": "vk-lab-pool",
    "metadata": {
      "call": "call-variant-pool",
      "lab_org": "spoof",
      "pool": "shared"
    }
  },
  {
    "id": "call-aliasCall",
    "parent_request_id": null,
    "provider": "openai",
    "model": "lab-a",
    "status": "success",
    "number_of_retries": 0,
    "fallback_index": 0,
    "cost": 0.01,
    "stream": false,
    "token_usage": {
      "prompt_tokens": 1000,
      "prompt_tokens_details": {
        "cached_tokens": 0,
        "cache_write_tokens": 0
      },
      "completion_tokens": 200,
      "total_tokens": 1200,
      "cost": {
        "input_cost": 0.008,
        "input_cost_details": {
          "text_cost": 0.008
        },
        "output_cost": 0.002,
        "output_cost_details": {
          "text_cost": 0.002
        },
        "total_cost": 0.01
      }
    },
    "virtual_key_id": "vk-lab-a",
    "metadata": {
      "call": "call-aliasCall",
      "lab_org": "a"
    }
  }
]
```

## 流末片段

### sse01

```json
{
  "usage": {
    "prompt_tokens": 1000,
    "prompt_tokens_details": {
      "cached_tokens": 0,
      "cache_write_tokens": 0
    },
    "completion_tokens": 200,
    "total_tokens": 1200
  }
}
```

### missingsse01

```json
{
  "usage": {
    "total_tokens": 0
  }
}
```

### breaksse01

```json
{
  "error": {
    "error": "unexpected EOF",
    "type": "provider_connection_failed",
    "message": "provider closed the stream before sending a completion marker (upstream connection ended mid-stream)"
  },
  "status_code": 502
}
```

## Virtual Key 覆盖后的公开目录

```json
{
  "prompt": "0.0000020000",
  "completion": "0.0000100000",
  "input_cache_read": "0.0000005000",
  "input_cache_write": "0.0000025000"
}
```

## 目录校验

```text
projection (['credit-a', 'credit-b'], ['credit-a'])
model keys {'rk_basis': 'CNY/1M', 'rk_cost_currency': 'USD', 'rk_default': '1', 'rk_enabled': '1', 'rk_id': 'credit-a', 'rk_input': '18.72', 'rk_label': '示例 a', 'rk_output': '93.6', 'rk_protocol': 'chat', 'rk_read': '4.68', 'rk_rev': 'R3', 'rk_route_group': 'rg1', 'rk_write': '23.40'}
duplicate refused
doubledefault refused
mixed refused
incomplete refused
negative refused
nan refused
withdraw ([], [])
unmarked (['credit-a'], ['credit-a'])
withdraw 2 (['credit-b'], ['credit-b'])
gateway raw direct after flag lab-a
```

## 网关本机耗时（毫秒）

```text
catalog n 30 median 0.9962980000000101 p95 2.5856840000000005
chat n 30 median 1.1251535000000104 p95 2.893226999999996
log n 30 median 0.5961495000000099 p95 0.9715060000000051
immediate visible 0
```

## 第二批日志

```text
{ '404/undefined': 30 }
2.5s later 0
```

## 第三批日志，毫秒与可见数

```text
0 0
500 0
2500 0
5000 10
```

## 金额，按 R1 和 R2 两套报价重算

```text
normal [1000, 200, 0, 0] 37440 46800
cache [600, 200, 400, 0] 31824 37440
upcost [1000, 200, 0, 0] 37440 46800
slowchange [1000, 200, 0, 0] 37440 46800
sse01 [1000, 200, 0, 0] 37440 46800
missingsse01 None None None
breaksse01 None None None
missing01 None None None
override2 [1000, 200, 0, 0] 37440 46800
overrideupcost [1000, 200, 0, 0] 37440 46800
samples 100000 exact 198582354243/25 ceil 7943342066 ceil_bias 47896.28 isolated_bias 14.28 carry 7943294170 residual -0.28 float_ceil_diffs 33
```

## 并发事务

```text
number of transactions actually processed: 128/128
number of failed transactions: 0 (0.000%)
hold|held|10
hold|insufficient|118
number of transactions actually processed: 100/100
number of failed transactions: 0 (0.000%)
pay|applied|1
pay|duplicate|99
number of transactions actually processed: 100/100
number of failed transactions: 0 (0.000%)
sub|applied|1
sub|duplicate|99
review|applied
suba|paid
subb|review
subc|paid
number of transactions actually processed: 100/100
number of failed transactions: 0 (0.000%)
refund|duplicate|99
refund|refunded|1
mismatch|review
review|review
number of transactions actually processed: 100/100
number of failed transactions: 0 (0.000%)
settle|duplicate|99
settle|settled|1
```

## 跨渠道付款原型

```text
applied
review
existing
review
review
applied
late|closed||1
new|fulfilled|wx|1
rev|fulfilled|q2|1
ali|new|10000|review
q|rev|10000|review
q2|rev|8766|won
wx|new|10000|won
z|late|10000|review
new|10000
rev|8766
```

## 账户核对，单位微元

```text
crash|cny|100000000|100000000|100000000|100000000|0|t
expiry|cny|20000000|20000000|20000000|20000000|0|t
fault|cny|1000000|1000000|1000000|1000000|0|t
pay|cny|87660000|87660000|87660000|87660000|0|t
sub|cny|60000000|60000000|60000000|60000000|0|t
wallet|cny|876544|876544|876544|876544|9000000|t
```

## 微信官方 SDK 与业务判定

```text
wechat valid signed-and-decrypted true apply true
wechat changed-body signed-and-decrypted false apply false
wechat amount signed-and-decrypted true apply false
wechat merchant signed-and-decrypted true apply false
wechat status signed-and-decrypted true apply false
wechat wrong-key-ref signed-and-decrypted false apply false
wechat currency signed-and-decrypted true apply false
```

## 支付宝官方 SDK 与业务判定

```text
alipay valid signature-gate true apply true
alipay changed-body signature-gate false apply false
alipay amount signature-gate true apply false
alipay merchant signature-gate true apply false
alipay status signature-gate true apply false
alipay app signature-gate true apply false
alipay repeat-key signature-gate false apply false
```

## 预算与限流补充

```text
VK budget, max_limit 0.003 USD, 1d
first  200    status=success cost=0.004
second 402    0.0040 >= 0.0030 dollars
management current_usage sampled 0 then 0.004
VK speed, request_max_limit 1, 1h
first  200
second 429    request limit exceeded (1/1, resets every 1h)
upstream request count 1 per VK
```

## 串联样例

独立于原六账户快照。以下依次为渠道、充值后余额、预占与余额、实际费用与余额、退款与余额、非零审计差额。末两行列为钱包、币种、余额、审计、分录、批次、冻结、是否一致。

```text
wx
payment 100000000
reserved 70200 99929800
charged 37440 99962560
refunded 12340000 87622560
purchase|100000000
reservation|-70200
settlement|32760
refund|-12340000
ali
payment 100000000
reserved 70200 99929800
charged 31824 99968176
refunded 12340000 87628176
purchase|100000000
reservation|-70200
settlement|38376
refund|-12340000
join-ali-O|cny|87628176|87628176|87628176|87628176|0|t
join-wx-O|cny|87622560|87622560|87622560|87622560|0|t
```
