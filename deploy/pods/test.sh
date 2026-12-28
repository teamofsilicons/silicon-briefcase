#!/usr/bin/env bash
# deploy/pods/test.sh IMAGE
# Tests the whole backend of Briefcase as it will run: the finished image as pods with a read-only disk, against an
# empty Postgres, a storage that keeps versions, and stand-ins for Accounts, Contacts and Organizations.
# Needs Docker and openssl. Ends with 0 only if every test passed, and never if one tested nothing.
. "$(dirname "$0")/lib.sh"
setup
echo "== migrate"
migrate && migrate || stop_here "the migrations failed"          # the second time there is nothing to do
run start; run moved; run api; run rows; run uploads; run two-copies
finish
