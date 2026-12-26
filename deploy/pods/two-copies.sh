#!/usr/bin/env bash
# deploy/pods/two-copies.sh IMAGE
# Shows that two copies of Briefcase behave like one (POD-STANDARD.md, "The test with two copies"). Needs Docker and openssl.
# It is part of test.sh. Ends with 0 only if everything passed.
. "$(dirname "$0")/lib.sh"
setup
migrate || stop_here "the migrations failed"
run two-copies
finish
