# Generate only an XCTest UI bundle. The Swift test selects the mounted app by URL.
require 'cgi'
require 'fileutils'

abort 'Expected NativeUI.swift in the temporary working directory' unless File.file?('NativeUI.swift')
project = 'NativeUI.xcodeproj'
Dir.mkdir(project)
File.write("#{project}/project.pbxproj", <<~'PBX')
// !$*UTF8*$!
{
  archiveVersion = 1;
  classes = {};
  objectVersion = 56;
  objects = {
    A00000000000000000000001 = {
      isa = PBXProject;
      buildConfigurationList = A00000000000000000000002;
      compatibilityVersion = "Xcode 14.0";
      developmentRegion = en;
      knownRegions = (en, Base);
      mainGroup = A00000000000000000000004;
      productRefGroup = A00000000000000000000005;
      projectDirPath = "";
      projectRoot = "";
      targets = (A00000000000000000000008);
    };
    A00000000000000000000002 = { isa = XCConfigurationList; buildConfigurations = (A00000000000000000000003); defaultConfigurationName = Debug; defaultConfigurationIsVisible = 0; };
    A00000000000000000000003 = { isa = XCBuildConfiguration; name = Debug; buildSettings = {
      SDKROOT = macosx;
      MACOSX_DEPLOYMENT_TARGET = 15.0;
      SWIFT_VERSION = 5.0;
      SWIFT_OPTIMIZATION_LEVEL = "-Onone";
      CLANG_ENABLE_MODULES = YES;
    }; };
    A00000000000000000000004 = { isa = PBXGroup; children = (A00000000000000000000006, A00000000000000000000005); sourceTree = "<group>"; };
    A00000000000000000000005 = { isa = PBXGroup; children = (A00000000000000000000007); name = Products; sourceTree = "<group>"; };
    A00000000000000000000006 = { isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = NativeUI.swift; sourceTree = "<group>"; };
    A00000000000000000000007 = { isa = PBXFileReference; explicitFileType = wrapper.cfbundle; path = NativeUI.xctest; sourceTree = BUILT_PRODUCTS_DIR; };
    A00000000000000000000008 = {
      isa = PBXNativeTarget;
      buildConfigurationList = A00000000000000000000009;
      buildPhases = (A0000000000000000000000B, A0000000000000000000000D);
      buildRules = ();
      dependencies = ();
      name = NativeUI;
      productName = NativeUI;
      productReference = A00000000000000000000007;
      productType = "com.apple.product-type.bundle.ui-testing";
    };
    A00000000000000000000009 = { isa = XCConfigurationList; buildConfigurations = (A0000000000000000000000A); defaultConfigurationName = Debug; defaultConfigurationIsVisible = 0; };
    A0000000000000000000000A = { isa = XCBuildConfiguration; name = Debug; buildSettings = {
      GENERATE_INFOPLIST_FILE = YES;
      PRODUCT_BUNDLE_IDENTIFIER = org.openmind.NativeUI;
      PRODUCT_NAME = NativeUI;
      CODE_SIGN_IDENTITY = "-";
      LD_RUNPATH_SEARCH_PATHS = ("$(inherited)", "@loader_path/../Frameworks", "@executable_path/../Frameworks");
    }; };
    A0000000000000000000000B = { isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (A0000000000000000000000C); runOnlyForDeploymentPostprocessing = 0; };
    A0000000000000000000000C = { isa = PBXBuildFile; fileRef = A00000000000000000000006; };
    A0000000000000000000000D = { isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0; };
  };
  rootObject = A00000000000000000000001;
}
PBX

schemes = "#{project}/xcshareddata/xcschemes"
FileUtils.mkdir_p(schemes)
File.write("#{schemes}/NativeUI.xcscheme", <<~XML)
<?xml version="1.0" encoding="UTF-8"?>
<Scheme version="1.7">
  <BuildAction parallelizeBuildables="NO" buildImplicitDependencies="YES">
    <BuildActionEntries>
      <BuildActionEntry buildForTesting="YES" buildForRunning="NO" buildForProfiling="NO" buildForArchiving="NO" buildForAnalyzing="NO">
        <BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="A00000000000000000000008" BuildableName="NativeUI.xctest" BlueprintName="NativeUI" ReferencedContainer="container:NativeUI.xcodeproj"/>
      </BuildActionEntry>
    </BuildActionEntries>
  </BuildAction>
  <TestAction buildConfiguration="Debug" shouldUseLaunchSchemeArgsEnv="NO">
    <Testables>
      <TestableReference skipped="NO" parallelizable="NO">
        <BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="A00000000000000000000008" BuildableName="NativeUI.xctest" BlueprintName="NativeUI" ReferencedContainer="container:NativeUI.xcodeproj"/>
      </TestableReference>
    </Testables>
    <EnvironmentVariables>
      <EnvironmentVariable key="OMH_UI_ROOT" value="#{CGI.escapeHTML(Dir.pwd)}" isEnabled="YES"/>
    </EnvironmentVariables>
  </TestAction>
</Scheme>
XML
