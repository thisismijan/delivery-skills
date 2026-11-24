#!/bin/bash
cd /tmp/dbench && python3 orch.py status 2>/tmp/dbench/status-counts.txt | python3 -c "
import sys,json
for l in sys.stdin:
    d=json.loads(l); print(d['stage'],d['attempt'],d['model'],d['run'].split('/')[1],d['resume'] or '-')"
cat /tmp/dbench/status-counts.txt
