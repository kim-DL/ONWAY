# MCP 사진으로 직원 납품처 일괄 등록

명세서와 손글씨 사진을 첨부하면 기존 거래처에 연결한다. 기본 대상은 로그인한 본인이다. 직원 이름을 지정하면 완전하고 유일한 활성 이름만 자동 확정한다. 같은 이름이나 부분 이름은 카드에서 직원을 선택한다. 직원이 확정되기 전에는 유료 인식을 하지 않는다.

명확한 거래처는 자동 선택한다. 애매한 상호만 선택하거나 제외한 뒤 한 번 승인한다. 선택하지 않은 항목은 부분 승인 뒤에도 남는다. 다른 날 명세서는 원본 날짜를 그대로 보여주며 오늘 납품 여부를 별도로 확인한다. 확인한 줄임말은 대상 직원의 기존 기억에만 추가한다.

## 도구와 승인 경계

- `preview_delivery_registration`은 모델과 카드에 공개한다. top-level `files`는 최대20장이다. `_meta["openai/fileParams"]`는 `["files"]`다.
- 파일 객체는 `download_url`, `file_id`, `mime_type`, `file_name` 네 필드를 선언한다. 앞 두 필드만 필수다. 형식은 [OpenAI 공식 파일 입력 계약](https://developers.openai.com/plugins/reference#define-file-inputs)을 따른다.
- `continue_delivery_registration`은 카드 전용이다. 한 호출에서 최대2장씩 처리한다. 남은 파일 URL은 카드 메모리와 도구 응답 `_meta`로만 이어 간다. 선택 가능한 호스트 파일 URL 갱신 API가 있으면 다음2장의 URL을 먼저 갱신한다.
- `commit_delivery_registration`은 카드 전용이다. 서버가 확인한 승인 capability, revision, 정확한 선택을 한 트랜잭션에 묶는다. 모델에 노출되는 본문과 `structuredContent`에는 capability가 없다.

`matched`는 연결만 완료한 상태다. 실제 목록 저장 후에만 `registered`로 바뀐다. 서버 저장 결과가 불명확하면 입력을 잠그고 같은 승인의 결과만 재확인한다. 확정된 거절은 수정 후 다시 승인할 수 있다.

## 권한

기존 직원 PIN과 OAuth를 사용한다. `geupsikgil:delivery.write` 추가 동의가 필요하다. 이전 조회·재고 쓰기 token에는 이 권한이 없다. 추가 동의 challenge에는 현재 동의한 scope와 새 scope의 합집합을 넣는다. 재고 쓰기를 동의하지 않은 연결에 재고 scope를 새로 요구하지 않는다.

타 직원 배정에는 별도 `MCP_DELIVERY_ASSIGNER_IDS`가 필요하다. 이 설정은 `MCP_ALLOWED_EMPLOYEE_IDS`에서 자동으로 늘어나지 않는다. 누락 시 타 직원 배정은 거절한다. 대상 직원은 활성 상태여야 하지만 MCP 로그인 허용 명단에 속할 필요는 없다.

목록과 줄임말의 소유자는 대상 직원이다. 감사 actor, `updatedByEmployeeId`, `confirmedByUid`는 실제 호출자다. 대상 직원을 호출자로 가장하지 않는다. commit 트랜잭션에서 caller 권한, OAuth family와 scope, 배정 권한, 활성 대상과 이름을 다시 확인한다. 관리자 PIN 경로는 추가하지 않는다.

## 파일과 실행 한도

다운로드는 검토한 정확한 HTTPS hostname만 허용한다. 기본은 `files.oaiusercontent.com`이다. 실제 호스트 관측 뒤 `MCP_FILE_DOWNLOAD_HOSTS`로 필요한 정확한 hostname만 추가한다. URL credentials, 임의 IP, private/reserved DNS 응답, redirect를 거절한다. 검증한 공인 IP에 DNS를 고정하고 bearer를 파일 서버에 보내지 않는다.

2026-11-08 실제 Codex·ChatGPT 첨부에서 `sdmntprkoreacentral.oaiusercontent.com`과 `oaisdmntprkoreacentral.blob.core.windows.net`을 관측했고 운영에는 위 기본 주소와 이 두 주소만 허용했다. 로컬 `functions/.env.onnuriway`도 같은3개 목록이다. 새 hostname을 임의로 추측하거나 Azure·OpenAI 전체 wildcard로 넓히지 않는다.1.15.1의 `mcp_delivery_photo_failed` WARNING은 실패 단계·정확한 hostname·허용한 응답 형식/상태만 남기며, URL 경로·query·file ID·사진·직원·키·원문 오류를 기록하지 않는다.

파일 한 장은 원본20MB, JPEG·PNG·WebP, 압축 해제4천만 픽셀까지다. RAM에서 회전·2400px/JPEG88 정제 후 기존 `invoiceImage` 검증을 적용한다. 원본·EXIF·base64·URL·원본 file ID는 Firestore, Storage, 감사 로그에 쓰지 않는다. 추출 필드와 파일·요청 hash만 보관한다.

전체 입력은20장·100행이다. 누적 상한을 넘는 파일은 결과에 실패로 남기고 앞선 결과를 보존한다. 이미100행을 채웠으면 남은 파일을 유료 인식하지 않는다. private 계획과 영구 receipt는 각각700KB를 넘기지 않는다. 전체 거래처 projection은 카드 `_meta`에만 전달하며 계획·receipt에 저장하지 않는다.

기존 조회 도구의20초 제한은 유지한다. 새 사진 도구는50초 안에서 한 chunk를 처리한다. 다운로드는8초, OCR은 chunk 시작부터39초 signal로 제한한다. 최종 계획 쓰기는47초 deadline과 현재 날짜·계획 만료를 다시 검사한다. 함수는60초, 1GiB, concurrency1, maxInstances3이다. 인스턴스당 동시에 정제하는 사진은 최대2장이다.

Sol/Luna, 공급자 제외, 공급받는 자·주소 확인, 기존 matcher를 공유한다. 주소 동등성 실패는 사용자 확인으로 남긴다. 비공개 설정은 기존 `OPENAI_API_KEY`, `KAKAO_REST_API_KEY`, `OPENAI_PROJECT_ID`, 모델 환경 설정을 사용한다. 경로 API는 이 작업에 연결하지 않는다.

## 재시도와 보존

사진 분석은 PWA와 동일한 `deliveryPlanningRates/scan_company` 일250회와 `scan_employee_{caller.employeeId}` 일60회를 공유한다. 타 직원에게 배정해도 실제 호출자의 한도로 계산한다. 소스별 안정된 request ID로 완료 추출을 재사용한다. paid 요청은 자동 재시도하지 않는다. 결과가 불명확한 pending과 다운로드·입력 실패를 구분한다.

OCR 완료 후 계획 준비가 실패했으면 완료 lock만 읽어 복원한다. 새 유료 호출을 하지 않는다. 같은 날 만료한 미리보기를 다시 열면 완료 추출을 유지하며 새 capability와 revision으로 갱신한다. 이전 승인은 사용할 수 없다.

미리보기 승인 시간은30분이고 private 계획은48시간 TTL이다. commit receipt에는 TTL을 두지 않는다. 원본 계획이 없어지거나 날짜·승인 시간이 지나도 같은 caller, OAuth family와 정확한 입력의 완료 결과는 현재 권한 확인 후 재확인할 수 있다. 목록·줄임말·감사·receipt는 같은 트랜잭션에 저장한다.

최신 목록에 추가만 합쳐 기존 순서, 오늘 직접 고른 목록, 대상 직원의 사진에서 유도한 항목을 유지한다. 기존 재고·입출고·납품사진 문서는 변경하지 않는다. 목록100곳과 기억500개, 별칭 revision·다른 정식 상호 충돌 방어를 유지한다.

## 검증

Functions TypeScript build, 기존 MCP HTTP/OAuth 회귀, native descriptor·파일 경계 단위 테스트, 새 카드 Chromium/WebKit 테스트, demo Firebase emulator 등록 트랜잭션을 사용한다. 실행 명령은 `node scripts/test-mcp-emulator.mjs`와 `MCP_BROWSER_TEST=true` 상태의 `functions/tests/mcp/delivery-write.browser.test.ts`다. 테스트 provider와 파일 downloader는 합성 사진으로 주입하므로 유료 API를 호출하지 않는다.

실제 MCP의 명세서·손글씨2장 전달과 서버 수신 원본 바이트 해시 일치,13행 중 자동6·확인7, 실제 ChatGPT 명세서1곳 연결과 승인 카드 표시를 확인했다. 운영 secret 접근과3개 정확한 파일 hostname도 검증됐다. 이 관측은 합성 HTTP 시험과 구분한다. 운영 업무 목록에 시험용 등록은 하지 않았다. 자세한 시점·revision·실패 이력과 보존 해시는 원본 workspace의 배포 기록을 참조한다.
