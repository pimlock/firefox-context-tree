"use strict";

// Generated from api/v3.schema.json by scripts/api-schema.js. Do not edit.
const API_SCHEMA = JSON.parse(String.raw`{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://pimlock.github.io/firefox-context-tree/api/v3.schema.json",
  "title": "Context Tree local API, protocol 3",
  "description": "Requests and replies on the local socket. Each request is one JSON line. The host checks the envelope; the extension checks params against the definition its method names.",
  "methods": {
    "action.submit": {
      "description": "Propose a batch of operations. Auto-approved batches run before the reply, which then has executed: true.",
      "params": {
        "$ref": "#/$defs/SubmitParams"
      },
      "result": {
        "$ref": "#/$defs/ActionResult"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found",
        "conflict",
        "stale_snapshot"
      ]
    },
    "action.wait": {
      "description": "Wait for a submitted batch to be approved and run, up to waitMs.",
      "params": {
        "$ref": "#/$defs/WaitParams"
      },
      "result": {
        "$ref": "#/$defs/ActionResult"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "not_found"
      ]
    }
  },
  "$defs": {
    "Request": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "v",
        "id",
        "method",
        "params"
      ],
      "properties": {
        "v": {
          "const": 3
        },
        "id": {
          "type": "string",
          "pattern": "^[A-Za-z0-9._:-]{1,64}$"
        },
        "method": {
          "enum": [
            "action.submit",
            "action.wait"
          ]
        },
        "auth": {
          "$ref": "#/$defs/Hex64"
        },
        "params": {
          "type": "object"
        }
      }
    },
    "Response": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "id",
            "ok",
            "result"
          ],
          "properties": {
            "id": {
              "type": "string"
            },
            "ok": {
              "const": true
            },
            "result": {
              "type": "object"
            }
          }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "id",
            "ok",
            "error"
          ],
          "properties": {
            "id": {
              "type": [
                "string",
                "null"
              ]
            },
            "ok": {
              "const": false
            },
            "error": {
              "$ref": "#/$defs/Error"
            }
          }
        }
      ]
    },
    "Error": {
      "type": "object",
      "required": [
        "code",
        "message",
        "retryable"
      ],
      "properties": {
        "code": {
          "$ref": "#/$defs/ErrorCode"
        },
        "message": {
          "type": "string"
        },
        "retryable": {
          "type": "boolean"
        },
        "details": {
          "type": "object"
        }
      }
    },
    "ErrorCode": {
      "$comment": "Provisional set. Clients that meet a code they do not know fall back on retryable.",
      "enum": [
        "invalid_request",
        "unknown_method",
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found",
        "conflict",
        "stale_snapshot",
        "unavailable",
        "internal"
      ]
    },
    "Hex32": {
      "type": "string",
      "pattern": "^[0-9a-f]{32}$"
    },
    "Hex64": {
      "type": "string",
      "pattern": "^[0-9a-f]{64}$"
    },
    "ContextRef": {
      "description": "A context's id or its exact name.",
      "type": "string",
      "minLength": 1
    },
    "TabId": {
      "type": "string",
      "minLength": 1
    },
    "TabIds": {
      "type": "array",
      "minItems": 1,
      "uniqueItems": true,
      "items": {
        "$ref": "#/$defs/TabId"
      }
    },
    "WaitMs": {
      "type": "integer",
      "minimum": 0,
      "maximum": 300000
    },
    "Operation": {
      "oneOf": [
        {
          "$ref": "#/$defs/MoveOperation"
        },
        {
          "$ref": "#/$defs/CloseOperation"
        },
        {
          "$ref": "#/$defs/NoteOperation"
        },
        {
          "$ref": "#/$defs/ReparentOperation"
        }
      ]
    },
    "MoveOperation": {
      "description": "Move tabs, all of them or the listed ones, from one context to another.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "source",
        "destination"
      ],
      "properties": {
        "type": {
          "const": "move"
        },
        "source": {
          "$ref": "#/$defs/ContextRef"
        },
        "destination": {
          "$ref": "#/$defs/ContextRef"
        },
        "all": {
          "const": true
        },
        "tabIds": {
          "$ref": "#/$defs/TabIds"
        },
        "includeDescendants": {
          "type": "boolean"
        }
      },
      "oneOf": [
        {
          "required": [
            "all"
          ]
        },
        {
          "required": [
            "tabIds"
          ]
        }
      ]
    },
    "CloseOperation": {
      "description": "Close tabs, all of them or the listed ones, in one context.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "context"
      ],
      "properties": {
        "type": {
          "const": "close"
        },
        "context": {
          "$ref": "#/$defs/ContextRef"
        },
        "all": {
          "const": true
        },
        "tabIds": {
          "$ref": "#/$defs/TabIds"
        },
        "includeDescendants": {
          "type": "boolean"
        }
      },
      "oneOf": [
        {
          "required": [
            "all"
          ]
        },
        {
          "required": [
            "tabIds"
          ]
        }
      ]
    },
    "NoteOperation": {
      "description": "Set a tab's note. An empty string removes it.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "context",
        "tabId",
        "note"
      ],
      "properties": {
        "type": {
          "const": "note"
        },
        "context": {
          "$ref": "#/$defs/ContextRef"
        },
        "tabId": {
          "$ref": "#/$defs/TabId"
        },
        "note": {
          "type": "string",
          "maxLength": 10000
        }
      }
    },
    "ReparentOperation": {
      "description": "Give a tab a new parent in the same context. null makes it a top-level tab.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "context",
        "tabId",
        "parentId"
      ],
      "properties": {
        "type": {
          "const": "reparent"
        },
        "context": {
          "$ref": "#/$defs/ContextRef"
        },
        "tabId": {
          "$ref": "#/$defs/TabId"
        },
        "parentId": {
          "type": [
            "string",
            "null"
          ],
          "minLength": 1
        }
      }
    },
    "SubmitParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "operations",
        "idempotencyKey"
      ],
      "properties": {
        "operations": {
          "type": "array",
          "minItems": 1,
          "maxItems": 100,
          "items": {
            "$ref": "#/$defs/Operation"
          }
        },
        "idempotencyKey": {
          "$ref": "#/$defs/Hex32"
        },
        "wait": {
          "enum": [
            "none",
            "approval"
          ]
        },
        "waitMs": {
          "$ref": "#/$defs/WaitMs"
        },
        "reason": {
          "type": "string",
          "maxLength": 200
        },
        "onDisconnect": {
          "enum": [
            "keep",
            "cancel"
          ]
        }
      }
    },
    "WaitParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "actionId"
      ],
      "properties": {
        "actionId": {
          "$ref": "#/$defs/Hex32"
        },
        "waitMs": {
          "$ref": "#/$defs/WaitMs"
        }
      }
    },
    "Approval": {
      "type": "object",
      "required": [
        "mode",
        "auto"
      ],
      "properties": {
        "mode": {
          "enum": [
            "manual",
            "window",
            "policy"
          ]
        },
        "auto": {
          "type": "boolean"
        },
        "expiresAt": {
          "type": "integer"
        },
        "howTo": {
          "type": "string"
        }
      }
    },
    "ContextSummary": {
      "type": "object",
      "required": [
        "id",
        "name"
      ],
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        }
      }
    },
    "OperationReceipt": {
      "type": "object",
      "required": [
        "type",
        "context",
        "tabs"
      ],
      "properties": {
        "type": {
          "enum": [
            "move",
            "close",
            "note",
            "reparent"
          ]
        },
        "context": {
          "$ref": "#/$defs/ContextSummary"
        },
        "destination": {
          "$ref": "#/$defs/ContextSummary"
        },
        "tabs": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string"
              },
              "title": {
                "type": "string"
              },
              "url": {
                "type": "string"
              }
            }
          }
        }
      }
    },
    "ActionResult": {
      "description": "executed is true once the batch has started to run. Results may gain fields; clients ignore fields they do not know.",
      "oneOf": [
        {
          "type": "object",
          "required": [
            "actionId",
            "state",
            "executed",
            "approval",
            "completed",
            "total",
            "operations"
          ],
          "properties": {
            "actionId": {
              "$ref": "#/$defs/Hex32"
            },
            "state": {
              "enum": [
                "running",
                "succeeded",
                "failed",
                "interrupted"
              ]
            },
            "executed": {
              "const": true
            },
            "approval": {
              "$ref": "#/$defs/Approval"
            },
            "completed": {
              "type": "integer",
              "minimum": 0
            },
            "total": {
              "type": "integer",
              "minimum": 1
            },
            "operations": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/OperationReceipt"
              }
            },
            "contexts": {
              "type": "array",
              "items": {
                "type": "object",
                "required": [
                  "id",
                  "revision"
                ],
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "revision": {
                    "type": "string"
                  },
                  "tabCount": {
                    "type": "integer",
                    "minimum": 0
                  }
                }
              }
            },
            "error": {
              "$ref": "#/$defs/Error"
            }
          }
        },
        {
          "type": "object",
          "required": [
            "actionId",
            "state",
            "executed",
            "code",
            "expiresAt",
            "approval",
            "next"
          ],
          "properties": {
            "actionId": {
              "$ref": "#/$defs/Hex32"
            },
            "state": {
              "const": "pending"
            },
            "executed": {
              "const": false
            },
            "code": {
              "type": "string",
              "pattern": "^[0-9a-f]{4}-[0-9a-f]{4}$"
            },
            "expiresAt": {
              "type": "integer"
            },
            "approval": {
              "$ref": "#/$defs/Approval"
            },
            "next": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "method",
                "params"
              ],
              "properties": {
                "method": {
                  "const": "action.wait"
                },
                "params": {
                  "$ref": "#/$defs/WaitParams"
                }
              }
            }
          }
        },
        {
          "type": "object",
          "required": [
            "actionId",
            "state",
            "executed"
          ],
          "properties": {
            "actionId": {
              "$ref": "#/$defs/Hex32"
            },
            "state": {
              "enum": [
                "rejected",
                "expired",
                "cancelled"
              ]
            },
            "executed": {
              "const": false
            }
          }
        }
      ]
    }
  }
}`);
