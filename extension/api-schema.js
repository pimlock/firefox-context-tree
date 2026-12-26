"use strict";

// Generated from api/v3.schema.json by scripts/api-schema.js. Do not edit.
const API_SCHEMA = JSON.parse(String.raw`{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://pimlock.github.io/firefox-context-tree/api/v3.schema.json",
  "title": "Context Tree local API, protocol 3",
  "description": "Requests and replies on the local socket, one JSON object per line. The host checks the envelope and passes params and results through; the extension checks params against the definition its method names, and owns pairing, scopes and approval.",
  "methods": {
    "client.pair": {
      "description": "Ask to pair a client. The user approves the code in Context Tree's settings and picks what it may read. Needs no auth. With a paired client's auth, it asks for different access for that client: approving updates it, and its old token works until then.",
      "params": {
        "$ref": "#/$defs/PairParams"
      },
      "result": {
        "$ref": "#/$defs/PairResult"
      },
      "errors": [
        "invalid_params",
        "conflict"
      ]
    },
    "client.status": {
      "description": "Whether this client's pairing is pending or approved, its scopes, and the current approval mode.",
      "params": {
        "$ref": "#/$defs/EmptyParams"
      },
      "result": {
        "$ref": "#/$defs/ClientStatus"
      },
      "errors": [
        "unauthorized"
      ]
    },
    "system.describe": {
      "description": "Protocol and extension version, and the methods this extension serves. Needs no auth.",
      "params": {
        "$ref": "#/$defs/EmptyParams"
      },
      "result": {
        "$ref": "#/$defs/Describe"
      },
      "errors": []
    },
    "context.list": {
      "description": "Contexts this client may read: open ones, and parked ones with the parked scope.",
      "params": {
        "$ref": "#/$defs/EmptyParams"
      },
      "result": {
        "$ref": "#/$defs/ContextList"
      },
      "errors": [
        "unauthorized",
        "forbidden"
      ]
    },
    "context.get": {
      "description": "One context's tab tree.",
      "params": {
        "$ref": "#/$defs/ContextParams"
      },
      "result": {
        "$ref": "#/$defs/Context"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found"
      ]
    },
    "context.open": {
      "description": "Bring a context's window to the front, opening it first if it is parked.",
      "params": {
        "$ref": "#/$defs/ContextParams"
      },
      "result": {
        "$ref": "#/$defs/Focused"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found"
      ]
    },
    "tab.search": {
      "description": "Tabs whose title, URL or note contains every word of the query.",
      "params": {
        "$ref": "#/$defs/SearchParams"
      },
      "result": {
        "$ref": "#/$defs/SearchResult"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden"
      ]
    },
    "tab.focus": {
      "description": "Make a tab the active one and bring its window to the front, opening a parked context first.",
      "params": {
        "$ref": "#/$defs/FocusParams"
      },
      "result": {
        "$ref": "#/$defs/Focused"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found"
      ]
    },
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
        "forbidden",
        "not_found"
      ]
    },
    "action.get": {
      "description": "A batch's current result. Without actionId, this client's latest batch.",
      "params": {
        "$ref": "#/$defs/GetActionParams"
      },
      "result": {
        "$ref": "#/$defs/ActionResult"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found"
      ]
    },
    "action.cancel": {
      "description": "Withdraw this client's own pending batch.",
      "params": {
        "$ref": "#/$defs/CancelParams"
      },
      "result": {
        "$ref": "#/$defs/ActionResult"
      },
      "errors": [
        "invalid_params",
        "unauthorized",
        "forbidden",
        "not_found",
        "conflict"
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
            "client.pair",
            "client.status",
            "system.describe",
            "context.list",
            "context.get",
            "context.open",
            "tab.search",
            "tab.focus",
            "action.submit",
            "action.wait",
            "action.get",
            "action.cancel"
          ]
        },
        "auth": {
          "description": "The client's token. Required except for client.pair and system.describe. On client.pair, a paired client's token asks to change that client's access.",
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
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "id",
            "progress"
          ],
          "properties": {
            "id": {
              "type": "string"
            },
            "progress": {
              "type": "object",
              "required": [
                "state"
              ],
              "properties": {
                "state": {
                  "type": "string"
                }
              }
            }
          }
        }
      ],
      "description": "Each request gets exactly one final line (ok true or false). Methods that wait may first send progress lines."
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
        },
        {
          "$ref": "#/$defs/ArchiveOperation"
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
      "description": "Set a tab's or context's note. Omit tabId to set the context's note. An empty string removes it.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "context",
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
      "description": "Give a tab a new parent in the same context. null makes it a top-level tab. In an open context the tab also moves in the tab strip, to follow the tree. A pinned tab can only have a pinned parent; anything else fails with invalid_params, as does a parent in another tab group. A tab's pinned field tells which are.",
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
    "ArchiveOperation": {
      "description": "Archive a whole context: its window closes, and clients no longer see it. Only the user can restore it, in the browser. note replaces the context's note.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "context"
      ],
      "properties": {
        "type": {
          "const": "archive"
        },
        "context": {
          "$ref": "#/$defs/ContextRef"
        },
        "note": {
          "type": "string",
          "maxLength": 10000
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
        },
        "operations": {
          "description": "With mode policy: the operation types approved without asking. close covers archive, and an archive with a note also needs note.",
          "type": "array",
          "items": {
            "enum": [
              "move",
              "close",
              "note",
              "reparent"
            ]
          }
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
            "reparent",
            "archive"
          ]
        },
        "context": {
          "$ref": "#/$defs/ContextLabel"
        },
        "destination": {
          "$ref": "#/$defs/ContextLabel"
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
    },
    "EmptyParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {}
    },
    "PairParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "name",
        "digest"
      ],
      "properties": {
        "name": {
          "description": "Shown on the pairing and approval cards, without its direction marks and control characters. A name with nothing visible is refused.",
          "type": "string",
          "minLength": 1,
          "maxLength": 60
        },
        "digest": {
          "$ref": "#/$defs/Hex64"
        },
        "write": {
          "description": "Ask to propose changes as well as read.",
          "type": "boolean"
        }
      }
    },
    "PairResult": {
      "type": "object",
      "required": [
        "code",
        "expiresAt"
      ],
      "properties": {
        "code": {
          "type": "string",
          "pattern": "^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$"
        },
        "expiresAt": {
          "type": "integer"
        }
      }
    },
    "Scopes": {
      "type": "object",
      "required": [
        "allContexts",
        "contextIds",
        "notes",
        "parked",
        "write"
      ],
      "properties": {
        "allContexts": {
          "type": "boolean"
        },
        "contextIds": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "notes": {
          "type": "boolean"
        },
        "parked": {
          "type": "boolean"
        },
        "write": {
          "type": "boolean"
        }
      }
    },
    "ClientStatus": {
      "oneOf": [
        {
          "type": "object",
          "required": [
            "state",
            "name",
            "code",
            "expiresAt"
          ],
          "properties": {
            "state": {
              "const": "pending"
            },
            "name": {
              "type": "string"
            },
            "code": {
              "type": "string"
            },
            "expiresAt": {
              "type": "integer"
            }
          }
        },
        {
          "type": "object",
          "required": [
            "state",
            "name",
            "scopes",
            "approval"
          ],
          "properties": {
            "state": {
              "const": "paired"
            },
            "name": {
              "type": "string"
            },
            "scopes": {
              "$ref": "#/$defs/Scopes"
            },
            "approval": {
              "$ref": "#/$defs/Approval"
            },
            "dataAllowed": {
              "const": false,
              "description": "Present only while the browser does not have the user's permission to share tabs with tools. Until the user gives it in Settings, every method that needs a paired client fails with forbidden."
            }
          }
        }
      ]
    },
    "Describe": {
      "type": "object",
      "required": [
        "protocol",
        "extensionVersion",
        "methods"
      ],
      "properties": {
        "protocol": {
          "const": 3
        },
        "extensionVersion": {
          "type": "string"
        },
        "methods": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      }
    },
    "ContextLabel": {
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
    "ContextSummary": {
      "type": "object",
      "required": [
        "id",
        "name",
        "state",
        "tabCount"
      ],
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "state": {
          "enum": [
            "open",
            "parked"
          ]
        },
        "tabCount": {
          "type": "integer",
          "minimum": 0
        },
        "note": {
          "description": "Only with the notes scope. Untrusted.",
          "type": "string"
        }
      }
    },
    "ContextList": {
      "type": "object",
      "required": [
        "contexts"
      ],
      "properties": {
        "contexts": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/ContextSummary"
          }
        }
      }
    },
    "Tab": {
      "type": "object",
      "required": [
        "id",
        "parentId",
        "title",
        "url"
      ],
      "properties": {
        "id": {
          "type": "string"
        },
        "parentId": {
          "type": [
            "string",
            "null"
          ]
        },
        "title": {
          "description": "Page text: untrusted. When the page failed to load, the title it had before, or its URL.",
          "type": "string"
        },
        "url": {
          "description": "http(s) only, without query, fragment or credentials.",
          "type": "string"
        },
        "failed": {
          "description": "true when the page failed to load, for example because its site could not be reached. Missing otherwise. A crashed tab is not marked.",
          "type": "boolean"
        },
        "note": {
          "description": "Only with the notes scope. Untrusted.",
          "type": "string"
        },
        "workIssues": {
          "type": "array",
          "items": {
            "type": "integer"
          }
        },
        "active": {
          "type": "boolean"
        },
        "pinned": {
          "description": "Whether the browser shows the tab as a pinned one, before the others. Extensions up to 0.30.0 do not send it.",
          "type": "boolean"
        },
        "openedAt": {
          "type": [
            "integer",
            "null"
          ]
        },
        "lastUsedAt": {
          "type": [
            "integer",
            "null"
          ]
        }
      }
    },
    "Context": {
      "type": "object",
      "required": [
        "id",
        "name",
        "state",
        "tabs"
      ],
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "state": {
          "enum": [
            "open",
            "parked"
          ]
        },
        "note": {
          "description": "Only with the notes scope. Untrusted.",
          "type": "string"
        },
        "tabs": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/Tab"
          }
        }
      }
    },
    "ContextParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "context"
      ],
      "properties": {
        "context": {
          "$ref": "#/$defs/ContextRef"
        }
      }
    },
    "SearchParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "query"
      ],
      "properties": {
        "query": {
          "type": "string",
          "maxLength": 200
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 200
        }
      }
    },
    "SearchResult": {
      "type": "object",
      "required": [
        "tabs"
      ],
      "properties": {
        "tabs": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "context",
              "tab",
              "trail"
            ],
            "properties": {
              "context": {
                "$ref": "#/$defs/ContextSummary"
              },
              "tab": {
                "$ref": "#/$defs/Tab"
              },
              "trail": {
                "description": "Titles of the tab's ancestors, outermost first.",
                "type": "array",
                "items": {
                  "type": "string"
                }
              }
            }
          }
        }
      }
    },
    "FocusParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "context",
        "tabId"
      ],
      "properties": {
        "context": {
          "$ref": "#/$defs/ContextRef"
        },
        "tabId": {
          "$ref": "#/$defs/TabId"
        }
      }
    },
    "Focused": {
      "type": "object",
      "required": [
        "context"
      ],
      "properties": {
        "context": {
          "$ref": "#/$defs/ContextLabel"
        },
        "opened": {
          "description": "true when a parked context was opened first.",
          "type": "boolean"
        }
      }
    },
    "GetActionParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [],
      "properties": {
        "actionId": {
          "$ref": "#/$defs/Hex32"
        }
      }
    },
    "CancelParams": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "actionId"
      ],
      "properties": {
        "actionId": {
          "$ref": "#/$defs/Hex32"
        }
      }
    }
  }
}`);
