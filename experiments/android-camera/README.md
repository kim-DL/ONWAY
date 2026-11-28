# 갤럭시 후면 카메라 비교

급식길 웹 카메라에서 흐렸던 작은 글씨가 같은 휴대전화의 Android 카메라 경로에서 선명해지는지 확인하는 앱이다. 미리보기를 켜 둔 상태에서 기기에 포함된 Google 한글 문자 인식기와 바코드 판독기가 포장을 읽는다. 비교 앱의 Android 패키지 이름은 `kr.onnuriway.camerastudy`다.

## 같은 제품으로 비교하기

1. 기본 카메라·스마트렌즈·급식길 비교 앱에서 같은 라벨을 같은 조명과 거리로 비춘다. 오모리 김치찌개라면 컵은 제품명과 작은 ‘내용량 150 g’을 각각 볼 수 있는 사례다.
2. 읽고 싶은 글씨를 누른다. 노란 원은 누른 위치이고, 흰 모서리는 판독기가 찾은 글줄이나 바코드다. 서로 다른 두 프레임에서 같은 위치와 내용이 확인되면 모서리가 초록색으로 바뀌고 읽은 내용이 아래에 나타난다. 카메라의 자동 초점 응답은 ‘렌즈 정보’에서 따로 확인한다.
3. 같은 거리에서 기본 배율과 기기가 허용하는 2·3배를 비교한다. 여러 후면 렌즈를 제공하는 기기에서는 ‘렌즈 선택’으로 하나씩 시험할 수 있다. 물리 단위로 보정된 최소 초점 거리가 있으면 메뉴에 대략적인 거리도 표시한다. 줌 배율, 초점 거리, 물리 렌즈 ID의 제공 여부는 기기마다 다르다. [Android 줌·초점 제어](https://developer.android.com/media/camera/camerax/configuration) · [Android 멀티카메라](https://developer.android.com/media/camera/camera2/multi-camera)
4. ‘렌즈 정보 → 정보 복사’로 선택한 배율, 지원 범위와 카메라가 보고한 초점 상태를 복사할 수 있다. 표시된 글자가 읽힐 때까지 걸리는 시간과 다시 비춘 횟수를 함께 비교한다. 개별 렌즈를 골랐을 때는 해당 렌즈의 촬영 결과에서 초점 상태를 가져온다. [물리 카메라의 촬영 결과](https://developer.android.com/reference/android/hardware/camera2/TotalCaptureResult#getPhysicalCameraTotalResults())
5. 사진을 남기려면 ‘사진 저장’을 누른다. Android 촬영기가 버튼을 누른 시점에 JPEG를 찍어 앨범의 ‘급식길’에 저장한다. 급식길의 기존 ‘AI 스캔 등록 → 앨범’에서 이 사진을 선택해 제품 초안을 만들 수 있다.

Android 카메라 권한은 앱을 처음 열 때 요청한다. 거절한 경우 재요청하거나 앱 권한 설정을 열 수 있다. 자동 초점 위치 제어를 제공하지 않는 렌즈에서도 직원이 눌러서 읽을 영역을 지정할 수 있다. 앱을 다른 화면으로 보내면 CameraX가 해당 화면의 카메라 사용을 중단한다. 비교 앱에는 인터넷 권한이 없고 모델과 계산이 모두 기기에 있다. OpenAI 판독과 재고 저장은 기존 급식길의 인증 흐름에서 수행한다. [Google CameraX·ML Kit 분석](https://developer.android.com/media/camera/camerax/mlkitanalyzer) · [Google 한글 문자 인식](https://developers.google.com/ml-kit/vision/text-recognition/v2/android)

## 열린 등록 초안에 촬영 결과 보내기

급식길 Android 웹 화면에서 ‘카메라 설정 → 촬영 앱·파일 선택’을 누른다. 시스템 선택기에서 ‘급식길로 촬영’이 보이면 해당 항목을 고른다. ‘촬영 후 돌아가기’를 누르면 요청한 앱에 그 사진 한 장의 JPEG 읽기 권한을 전달한다. 촬영을 취소하면 빈 결과로 돌아간다. 촬영기를 보여 주는 위치와 지원 여부는 브라우저와 Android 파일 선택기에 따라 다르다. 단독으로 앱을 열면 ‘사진 저장’으로 기존처럼 앨범에 보관할 수 있다. [Android 파일 가져오기](https://developer.android.com/guide/components/intents-common#Storage)

촬영 결과는 앱 전용 캐시 디렉터리에 기록한다. 외부에는 해당 파일의 읽기 권한만 부여한다. 다음 전달용 사진을 준비할 때 이 디렉터리에서 하루 이상 된 촬영 파일을 정리한다. Android 11 이상에서 ‘기본 카메라로 촬영’은 시스템 카메라를 여는 경로다. [Android 11 카메라 호출 변경](https://developer.android.com/about/versions/11/behavior-changes-11#media-capture) · [AndroidX FileProvider](https://developer.android.com/reference/androidx/core/content/FileProvider)

Windows의 Android 14 Robolectric 검사 13개에서 사진 선택 요청의 MIME, 카메라를 열기 전 취소, 캐시 정리, 전달 실패 후 재시도와 권한 안내를 확인했다. ARM64 앱의 서명·16 KiB 정렬과 최종 매니페스트를 검사했다. Android Lint 오류는 0개다. Android 기기용 `DraftPhotoTest`는 테스트 포장 JPEG의 임시 URI를 두 번 열어 바이트를 비교하고 공유 범위 밖의 경로가 거절되는지 검사한다. 해당 테스트 APK까지 빌드했다. 연결된 Android 기기가 없어 실제 URI 수신·렌즈 동작은 이번 로컬 검증에서 실행하지 못했다.

## 로컬 검증과 재현

JDK 17 또는 21, Gradle 8.13, Android SDK Platform 36과 Build Tools 35.0.0을 사용한다. Android 11 이상을 대상으로 한다. 저장소 루트에서 실행할 수 있다.

```powershell
gradle -p experiments/android-camera assembleDebug testDebugUnitTest lintDebug assembleDebugAndroidTest
```

S26은 `experiments/android-camera/build/outputs/apk/debug/onnuriway-camera-arm64-v8a-debug.apk`를 사용한다. 같은 폴더의 `x86_64` 파일은 에뮬레이터용이다. 시험 포장 PNG는 계측 테스트에만 포함된다. 패키지 의존성을 설치한 프로젝트에서 같은 이미지를 다시 만들 수 있다.

```powershell
node experiments/android-camera/make-test-label.mjs experiments/android-camera/src/androidTest/assets/package-label.png
```

Android 계측 검사 `BundledLabelTest`는 시험 이미지 한 장에서 ‘감자만두’, ‘내용량 750 g’과 EAN-13 `8801791000192`를 실제 내장 모델로 읽도록 한다. 지정한 시험용 Android 기기 한 대가 연결된 환경에서 `gradle -p experiments/android-camera connectedDebugAndroidTest`로 실행한다. 이 검사는 인쇄 글씨를 읽을 수 있는 모델인지 확인한다. S26 렌즈의 근접 촬영은 위의 동일 제품 비교로 판단한다.

2026년 11월 29일 로컬에서 휴대전화용·에뮬레이터용 앱과 계측 테스트 APK를 빌드했다. Android 14 테스트 환경에서 권한 거절 후 복귀, 가로 화면, 작은 글줄 선택, 반복 판독, 배율과 초점 표시를 포함한 8개 검사가 통과했다. Android Lint 오류는 0개였다. ARM64 앱의 서명, 16 KiB 정렬, 카메라 권한과 내장 모델 파일도 확인했다. 독립 판독기 ZXing이 시험 포장 전체와 바코드 부분에서 같은 번호를 읽었다. 이 PC에서는 하드웨어 가상화가 꺼져 있고 소프트웨어 에뮬레이터도 부팅되지 않아 Android 기기의 실시간 판독·사진 저장과 실물 S26 초점 거리는 검증하지 못했다.
