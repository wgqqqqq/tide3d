require 'xcodeproj'
proj = Xcodeproj::Project.new('Harbor.xcodeproj')
tests = proj.new_target(:ui_test_bundle, 'HarborTouch', :ios, '16.0', nil, :swift)
tests.add_file_references([proj.main_group.new_file('Touch.swift')])
tests.build_configurations.each do |cfg|
  cfg.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.tide3d.harbor.testing',
    'SWIFT_VERSION' => '5.0', 'GENERATE_INFOPLIST_FILE' => 'YES',
    'TARGETED_DEVICE_FAMILY' => '1,2',
    'CODE_SIGNING_ALLOWED' => 'NO'
  })
end
proj.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(tests)
scheme.add_test_target(tests)
scheme.save_as(proj.path, 'HarborTouch', true)
