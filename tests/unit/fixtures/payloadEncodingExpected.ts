// Captured from the original payload functions before adding caches and the JSON fast path.
export default {
  json: [
    {
      input: '{"big":900719925474099312345,"negative":-900719925474099312345}',
      output: '{\n  "big": 900719925474099312345,\n  "negative": -900719925474099312345\n}',
    },
    {
      input: '{"float":123.456,"decimal":1.0,"zero":-0,"large":1e21,"small":1e-7}',
      output: '{\n  "float": 123.456,\n  "decimal": 1,\n  "zero": 0,\n  "large": 1e+21,\n  "small": 1e-7\n}',
    },
    {
      input: '{"float":1234567890.123456789,"large":1000000000000000000000,"negative":-123456789012345}',
      output: '{\n  "float": 1234567890.123456789,\n  "large": 1e+21,\n  "negative": -123456789012345\n}',
    },
    {
      input:
        '{"text":"\u4f60\u597d \ud83d\ude00","escaped":"quote\\" slash\\\\ newline\\n","special":"\u2028\u007f\u00ad","lone":"\\ud800"}',
      output:
        '{\n  "text": "\u4f60\u597d \ud83d\ude00",\n  "escaped": "quote\\" slash\\\\ newline\\n",\n  "special": "\\u2028\\u007f\\u00ad",\n  "lone": "\ud800"\n}',
    },
    {
      input: '{"nested":[[1,2],{"a":true,"empty":null,"b":"unicode \\u2028"}]}',
      output:
        '{\n  "nested": [\n    [\n      1,\n      2\n    ],\n    {\n      "a": true,\n      "empty": null,\n      "b": "unicode \\u2028"\n    }\n  ]\n}',
    },
    {
      input: ' 0 ',
      output: null,
    },
    {
      input: 'false',
      output: null,
    },
    {
      input: 'null',
      output: null,
    },
    {
      input: '""',
      output: null,
    },
    {
      input: '{"number":01}',
      output: '{\n  "number": 1\n}',
    },
    {
      input: '{invalid json}',
      error: "Expected property name or '}' in JSON at position 1 (line 1 column 2)",
    },
  ],
  schemas: [
    {
      name: 'protobuf',
      schema: 'syntax="proto3"; message Reading { string name = 1; int32 value = 2; }',
      messages: [
        {
          input: '{"name":"sensor","value":42}',
          hex: '0a0673656e736f72102a',
          text: 'Reading {\n    name: "sensor",\n    value: 42\n}',
          json: '{"name":"sensor","value":42}',
        },
        {
          input: '{"name":"\u4f60\u597d","value":-17}',
          hex: '0a06e4bda0e5a5bd10efffffffffffffffff01',
          text: 'Reading {\n    name: "\u4f60\u597d",\n    value: -17\n}',
          json: '{"name":"\u4f60\u597d","value":-17}',
        },
        {
          input: '{"name":"","value":0}',
          hex: '0a001000',
          text: 'Reading {\n    name: "",\n    value: 0\n}',
          json: '{"name":"","value":0}',
        },
      ],
    },
    {
      name: 'avro',
      schema:
        '{"type":"record","name":"Reading","fields":[{"name":"name","type":"string"},{"name":"value","type":"int"}]}',
      messages: [
        {
          input: '{"name":"sensor","value":42}',
          hex: '0c73656e736f7254',
          text: '{"name":"sensor","value":42}',
          json: '{"name":"sensor","value":42}',
        },
        {
          input: '{"name":"\u4f60\u597d","value":-17}',
          hex: '0ce4bda0e5a5bd21',
          text: '{"name":"\u4f60\u597d","value":-17}',
          json: '{"name":"\u4f60\u597d","value":-17}',
        },
        {
          input: '{"name":"","value":0}',
          hex: '0000',
          text: '{"name":"","value":0}',
          json: '{"name":"","value":0}',
        },
      ],
    },
  ],
  scripts: [
    {
      script: 'execute(value => value.toUpperCase())',
      payloadType: 'Plaintext',
      input: 'hello',
      msgType: 'received',
      output: 'HELLO',
    },
    {
      script: 'execute((value, direction, index) => JSON.stringify({ value, direction, index }))',
      payloadType: 'JSON',
      input: '{"value":1}',
      msgType: 'publish',
      index: 2,
      output: '{"value":{"value":1},"direction":"publish","index":2}',
    },
    {
      script: 'execute(f); function f(value) { return value + "!" }',
      payloadType: 'Plaintext',
      input: 'hello',
      msgType: 'received',
      output: 'hello!',
    },
    {
      script: 'undefined',
      payloadType: 'Plaintext',
      input: '',
      msgType: 'received',
      output: 'undefined',
    },
  ],
  failures: [
    {
      module: 'protobuf',
      method: 'serializeProtobufToBuffer',
      args: ['{"value":"wrong"}', 'syntax="proto3"; message Reading { string name = 1; int32 value = 2; }', 'Reading'],
      binary: false,
      error: 'Message serialization error: Message serialization error: value: integer expected',
      errorType: 'SyntaxError',
    },
    {
      module: 'protobuf',
      method: 'deserializeBufferToProtobuf',
      args: ['01', 'syntax="proto3"; message Reading { string name = 1; int32 value = 2; }', 'Missing'],
      binary: true,
      error: 'Message deserialization error: no such type: Missing',
      errorType: 'SyntaxError',
    },
    {
      module: 'protobuf',
      method: 'deserializeBufferToProtobuf',
      args: ['ff', 'syntax="proto3"; message Reading { string name = 1; int32 value = 2; }', 'Reading'],
      binary: true,
      error:
        'Message deserialization error: Index out of range: the reader was at position 1 and tried to read 10 more (bytes), but the given buffer was 1 bytes',
      errorType: 'SyntaxError',
    },
    {
      module: 'avro',
      method: 'parseSchema',
      args: ['not JSON'],
      binary: false,
      error: 'Schema not following JSON format: Unexpected token \'o\', "not JSON" is not valid JSON',
      errorType: 'Error',
    },
    {
      module: 'avro',
      method: 'parseSchema',
      args: ['{"type":"unknownType"}'],
      binary: false,
      error: 'unknown type: "unknownType"',
      errorType: 'Error',
    },
    {
      module: 'avro',
      method: 'serializeAvroToBuffer',
      args: [
        '{"name":"x","value":"wrong"}',
        '{"type":"record","name":"Reading","fields":[{"name":"name","type":"string"},{"name":"value","type":"int"}]}',
      ],
      binary: false,
      error: 'Message serialization error: invalid "int": "wrong"',
      errorType: 'Error',
    },
    {
      module: 'avro',
      method: 'deserializeBufferToAvro',
      args: [
        'ff',
        '{"type":"record","name":"Reading","fields":[{"name":"name","type":"string"},{"name":"value","type":"int"}]}',
      ],
      binary: true,
      error: 'Message deserialization error: truncated buffer',
      errorType: 'Error',
    },
  ],
}
