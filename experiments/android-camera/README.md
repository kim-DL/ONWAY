# 갤럭시 후면 카메라 비교

급식길 웹 카메라에서 흐렸던 작은 글씨가 같은 휴대전화의 Android 카메라 경로에서 선명해지는지 확인하는 앱이다. 미리보기를 켜 둔 상태에서 기기에 포함된 Google 한글 문자 인식기와 바코드 판독기가 포장을 읽는다. 비교 앱의 Android 패키지 이름은 `kr.onnuriway.camerastudy`다.

## 같은 제품으로 비교하기

1. 기본 카메라·스마트렌즈·급식길 비교 앱에서 같은 라벨을 같은 조명과 거리로 비춘다. 오모리 김치찌개라면 컵은 제품명과 작은 ‘내용량 150 g’을 각각 볼 수 있는 사례다.
2. 읽고 싶은 글씨를 누른다. 노란 원은 누른 위치이고, 흰 모서리는 판독기가 찾은 글줄이나 바코드다. 서로 다른 두 프레임에서 같은 위치와 내용이 확인되면 모서리가 초록색으로 바뀌고 읽은 내용이 아래에 나타난다. 카메라의 자동 초점 응답은 ‘렌즈 정보’에서 따로 확인한다.
3. 같은 거리에서 기본 배율과 기기가 허용하는 2·3배를 비교한다. 여러 후면 렌즈를 제공하는 기기에서는 ‘렌즈 선택’으로 하나씩 시험할 수 있다. 물리 단위로 보정된 최소 초점 거리가 있으면 메뉴에 대략적인 거리도 표시한다. 줌 배율, 초점 거리, 물리 렌즈 ID의 제공 여부는 기기마다 다르다. [Android 줌·초점 제어](https://developer.android.com/media/camera/camerax/configuration) · [Android 멀티카메라](https://developer.android.com/media/camera/camera2/multi-camera)
4. ‘렌즈 정보 → 정보 복사’로 선택한 배율, 지원 범위와 카메라가 보고한 초점 상태를 복사할 수 있다. 표시된 글자가 읽힐 때까지 걸리는 시간과 다시 비춘 횟수를 함께 비교한다. 개별 렌즈를 골랐을 때는 해당 렌즈의 촬영 결과에서 초점 상태를 가져온다. [물리 카메라의 촬영 결과](https://developer.android.com/reference/android/hardware/camera2/TotalCaptureResult#getPhysicalCameraTotalResults())
5. 사진을 남기려면 ‘사진 저장’을 누른다. Android 촬영기가 버튼을 누른 시점에 JPEG를 찍어 앨범의 ‘급식길’에 저장한다. 급식길의 기존 ‘AI 스캔 등록 → 앨범’에서 이 사진을 선택해 제품 초안을 만들 수 있다.

Android 카메라 권한은 앱을 처음 열 때 요청한다. 거절한 경우 재요청하거나 앱 권한 설정을 열 수 있다. 자동 초점이 닿지 않는 렌즈에서도 누른 위치의 글씨를 읽을 수 있다. 앱을 다른 화면으로 보내면 CameraX가 해당 화면의 카메라 사용을 중단한다. 비교 앱에는 인터넷 권한이 없고 모델과 계산이 모두 기기에 있다. OpenAI 판독과 재고 저장은 기존 급식길의 인증 흐름에서 수행한다. [Google CameraX·ML Kit 분석](https://developer.android.com/media/camera/camerax/mlkitanalyzer) · [Google 한글 문자 인식](https://developers.google.com/ml-kit/vision/text-recognition/v2/android)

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
