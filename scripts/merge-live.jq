# The workflow from the repository, with what was set up by hand in the running
# n8n ($live) kept: credentials, switched-off nodes, the chat and the spreadsheet.
# The three nodes that depend on the AI provider are kept as they are, so that a
# provider chosen there survives an update.
def provider: ["Prepare AI request", "Ask Claude", "Read AI answer"];

($live[0] | if type == "array" then .[0] else . end) as $running
| ($running.nodes | map({key: .name, value: .}) | from_entries) as $old
| .nodes |= map(
    $old[.name] as $was
    | if $was == null then .
      elif IN(.name; provider[]) then $was + {position}
      else
        (if $was.credentials then .credentials = $was.credentials else . end)
        | (if $was.disabled then .disabled = true else . end)
        | reduce ("chatId", "documentId", "sheetName") as $key (.;
            if $was.parameters[$key] then .parameters[$key] = $was.parameters[$key] else . end)
      end)
